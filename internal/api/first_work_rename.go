package api

import (
	"context"
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"
	"time"
	"unicode"

	"github.com/tako-dev/tako/internal/config"
	"github.com/tako-dev/tako/internal/projects"
)

const (
	firstWorkSettledCacheMax = 512
	firstWorkAIGenTimeout    = 20 * time.Second
)

var trivialContinuationWords = map[string]bool{
	"ok": true, "okay": true, "yes": true, "no": true, "continue": true, "go": true,
	"proceed": true, "tiep": true, "tieptuc": true, "tiep-tuc": true, "duoc": true,
	"lam": true, "lam-di": true, "uh": true, "uk": true, "y": true, "n": true,
}

var branchSlugStopwords = map[string]bool{
	"the": true, "a": true, "an": true, "and": true, "or": true, "to": true, "in": true,
	"on": true, "of": true, "for": true, "with": true, "from": true, "into": true,
	"please": true, "can": true, "you": true, "help": true, "me": true, "let": true,
	"lets": true, "we": true, "need": true, "want": true, "this": true, "that": true,
	"is": true, "are": true, "be": true, "it": true, "by": true,
	// Vietnamese common filler words (transliterated)
	"hay": true, "giup": true, "minh": true, "toi": true, "ban": true, "cho": true,
	"cua": true, "trong": true, "tren": true, "voi": true, "nhung": true, "cac": true,
	"mot": true, "nay": true, "nhe": true, "nha": true, "di": true, "xem": true,
	"thu": true, "kiem": true, "tra": true, "va": true, "la": true, "o": true,
}

var viRuneFold = strings.NewReplacer(
	"à", "a", "á", "a", "ả", "a", "ã", "a", "ạ", "a",
	"ă", "a", "ằ", "a", "ắ", "a", "ẳ", "a", "ẵ", "a", "ặ", "a",
	"â", "a", "ầ", "a", "ấ", "a", "ẩ", "a", "ẫ", "a", "ậ", "a",
	"đ", "d",
	"è", "e", "é", "e", "ẻ", "e", "ẽ", "e", "ẹ", "e",
	"ê", "e", "ề", "e", "ế", "e", "ể", "e", "ễ", "e", "ệ", "e",
	"ì", "i", "í", "i", "ỉ", "i", "ĩ", "i", "ị", "i",
	"ò", "o", "ó", "o", "ỏ", "o", "õ", "o", "ọ", "o",
	"ô", "o", "ồ", "o", "ố", "o", "ổ", "o", "ỗ", "o", "ộ", "o",
	"ơ", "o", "ờ", "o", "ớ", "o", "ở", "o", "ỡ", "o", "ợ", "o",
	"ù", "u", "ú", "u", "ủ", "u", "ũ", "u", "ụ", "u",
	"ư", "u", "ừ", "u", "ứ", "u", "ử", "u", "ữ", "u", "ự", "u",
	"ỳ", "y", "ý", "y", "ỷ", "y", "ỹ", "y", "ỵ", "y",
)

func foldVietnameseASCII(s string) string {
	lower := strings.ToLower(s)
	folded := viRuneFold.Replace(lower)
	var b strings.Builder
	b.Grow(len(folded))
	for _, r := range folded {
		if r <= unicode.MaxASCII {
			b.WriteRune(r)
		} else {
			b.WriteByte(' ')
		}
	}
	return b.String()
}

func isNonSubstantiveFirstPrompt(rawPrompt string) bool {
	p := strings.TrimSpace(rawPrompt)
	if p == "" {
		return true
	}
	// Bare slash commands (e.g. "/status", "/model gpt-5", "/compact") should not trigger branch rename.
	if strings.HasPrefix(p, "/") {
		fields := strings.Fields(p)
		if len(fields) <= 2 {
			return true
		}
		p = strings.TrimSpace(strings.Join(fields[1:], " "))
	}
	folded := projects.SanitizeBranchSlug(foldVietnameseASCII(p), 6)
	if folded == "" || trivialContinuationWords[folded] {
		return true
	}
	return len(folded) < 3
}

func deriveFallbackBranchSlugFromPrompt(rawPrompt string) string {
	p := strings.TrimSpace(rawPrompt)
	if idx := strings.IndexByte(p, '\n'); idx > 0 {
		firstLine := strings.TrimSpace(p[:idx])
		if len(firstLine) >= 6 {
			p = firstLine
		}
	}
	if strings.HasPrefix(p, "/") {
		fields := strings.Fields(p)
		if len(fields) > 1 {
			p = strings.Join(fields[1:], " ")
		}
	}
	ascii := foldVietnameseASCII(p)
	rawSlug := projects.SanitizeBranchSlug(ascii, 12)
	if rawSlug == "" {
		return ""
	}
	parts := strings.Split(rawSlug, "-")
	var kept []string
	for _, w := range parts {
		if w == "" || branchSlugStopwords[w] {
			continue
		}
		kept = append(kept, w)
		if len(kept) >= 4 {
			break
		}
	}
	if len(kept) == 0 {
		return projects.SanitizeBranchSlug(rawSlug, 4)
	}
	return strings.Join(kept, "-")
}

func buildFirstWorkBranchNamePrompt(firstPrompt, customPrompt string) string {
	var sections []string
	cp := strings.TrimSpace(customPrompt)
	if cp != "" {
		if len(cp) > customPromptCharLimit {
			cp = cp[:customPromptCharLimit]
		}
		sections = append(sections, cp, "")
		sections = append(sections, "Generate a git branch name that summarizes the coding task described below.")
	} else {
		sections = append(sections, "Generate a short git branch name that summarizes the coding task described below.")
	}
	trimmed := strings.TrimSpace(firstPrompt)
	if len(trimmed) > 2000 {
		trimmed = trimmed[:2000]
	}
	sections = append(
		sections,
		"Output ONLY the branch name on a single line, nothing else.",
		"",
		"User request:",
		trimmed,
	)
	return strings.Join(sections, "\n")
}

func (s *Server) markFirstWorkSettled(incarnationKey string) {
	s.firstWorkMu.Lock()
	defer s.firstWorkMu.Unlock()
	if s.firstWorkSettled == nil {
		s.firstWorkSettled = make(map[string]bool)
	}
	if len(s.firstWorkSettled) >= firstWorkSettledCacheMax {
		s.firstWorkSettled = make(map[string]bool)
	}
	s.firstWorkSettled[incarnationKey] = true
}

func (s *Server) maybeAutoRenameBranchOnFirstWork(cwd, prompt string) {
	cwd = strings.TrimSpace(cwd)
	prompt = strings.TrimSpace(prompt)
	if cwd == "" || isNonSubstantiveFirstPrompt(prompt) {
		return
	}
	canon := config.CanonicalizePath(cwd)
	if canon == "" {
		return
	}

	// Never auto-rename a main repository checkout.
	if s.Projects != nil {
		if prjs, err := s.Projects.List(); err == nil {
			for _, prj := range prjs {
				if strings.EqualFold(prj.CanonicalPath, canon) {
					return
				}
			}
		}
	}

	s.firstWorkMu.Lock()
	if s.firstWorkBusy == nil {
		s.firstWorkBusy = make(map[string]bool)
	}
	if s.firstWorkSettled == nil {
		s.firstWorkSettled = make(map[string]bool)
	}
	if s.firstWorkBusy[canon] {
		s.firstWorkMu.Unlock()
		return
	}
	s.firstWorkBusy[canon] = true
	s.firstWorkMu.Unlock()

	go func() {
		defer func() {
			s.firstWorkMu.Lock()
			delete(s.firstWorkBusy, canon)
			s.firstWorkMu.Unlock()
		}()
		s.runFirstWorkBranchRename(cwd, canon, prompt)
	}()
}

func (s *Server) runFirstWorkBranchRename(cwd, canon, prompt string) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	branchOut, _, err := runGitReadOnlyCommand(ctx, cwd, "symbolic-ref", "--quiet", "--short", "HEAD")
	if err != nil {
		return
	}
	currentBranch := strings.TrimSpace(branchOut)
	if currentBranch == "" {
		return
	}
	incarnationKey := canon + "\x00" + currentBranch

	s.firstWorkMu.Lock()
	alreadySettled := s.firstWorkSettled[incarnationKey]
	s.firstWorkMu.Unlock()
	if alreadySettled {
		return
	}

	// Only auto-rename creature-named branches created by Tako (never user-chosen branch names or external worktrees).
	if !projects.IsAutoGeneratedCreatureBranchName(currentBranch) {
		s.markFirstWorkSettled(incarnationKey)
		return
	}
	if !isTakoEligibleAutoRenameWorktree(ctx, cwd, currentBranch) {
		s.markFirstWorkSettled(incarnationKey)
		return
	}

	// Preserve published branches that already have an upstream tracking ref.
	if upOut, _, upErr := runGitReadOnlyCommand(ctx, cwd, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"); upErr == nil && strings.TrimSpace(upOut) != "" {
		s.markFirstWorkSettled(incarnationKey)
		return
	}

	slug := s.generateBranchSlugForFirstWork(ctx, cwd, prompt)
	if slug == "" || projects.IsAutoGeneratedCreatureBranchName(slug) {
		slug = deriveFallbackBranchSlugFromPrompt(prompt)
	}
	if slug == "" {
		return
	}

	unlock := lockWorkspaceGit(cwd)
	recheckDone := false
	defer func() {
		if !recheckDone {
			unlock()
		}
	}()

	// Re-verify under workspace Git lock that the user did not switch or push the branch during generation.
	reBranchOut, _, reErr := runGitReadOnlyCommand(ctx, cwd, "symbolic-ref", "--quiet", "--short", "HEAD")
	if reErr != nil || strings.TrimSpace(reBranchOut) != currentBranch {
		s.markFirstWorkSettled(incarnationKey)
		return
	}
	if upOut, _, upErr := runGitReadOnlyCommand(ctx, cwd, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"); upErr == nil && strings.TrimSpace(upOut) != "" {
		s.markFirstWorkSettled(incarnationKey)
		return
	}

	newBranch := resolveUniqueBranchName(ctx, cwd, slug, currentBranch)
	if newBranch == "" || newBranch == currentBranch {
		s.markFirstWorkSettled(incarnationKey)
		return
	}

	if _, mutErr := runWorkspaceGitMutation(ctx, cwd, "branch", "-m", currentBranch, newBranch); mutErr != nil {
		return
	}
	s.markFirstWorkSettled(incarnationKey)
	s.markFirstWorkSettled(canon + "\x00" + newBranch)
	unlock()
	recheckDone = true

	s.syncWorktreeMetaDisplayNameOnRename(cwd, currentBranch, newBranch)
	if s.Events != nil {
		s.Events.Publish("project.updated", map[string]string{
			"worktree":   cwd,
			"old_branch": currentBranch,
			"branch":     newBranch,
		})
	}
	s.publishGitMutation(ctx, cwd)
}

func isTakoEligibleAutoRenameWorktree(ctx context.Context, cwd, branch string) bool {
	if cfgOut, _, err := runGitReadOnlyCommand(ctx, cwd, "config", "--get", "branch."+branch+".takoManaged"); err == nil {
		if strings.EqualFold(strings.TrimSpace(cfgOut), "true") {
			return true
		}
	}
	clean := strings.ReplaceAll(strings.ToLower(filepath.Clean(cwd)), `\`, "/")
	return strings.Contains(clean, "/.tako-worktrees/")
}

func (s *Server) generateBranchSlugForFirstWork(ctx context.Context, cwd, firstPrompt string) string {
	aiEnabled := true
	var req gitGenerateCommitMessageRequest
	if s.DB != nil {
		if raw, ok, err := s.DB.GetSetting("app_settings"); err == nil && ok && len(raw) > 0 {
			var stored struct {
				AutoRenameBranchFromWork *bool  `json:"autoRenameBranchFromWork"`
				DefaultAgentID           string `json:"defaultAgentId"`
				SourceControlAi          struct {
					Enabled      *bool  `json:"enabled"`
					Agent        string `json:"agent"`
					Model        string `json:"model"`
					Effort       string `json:"effort"`
					CustomPrompt string `json:"customPrompt"`
				} `json:"sourceControlAi"`
			}
			if json.Unmarshal(raw, &stored) == nil {
				if stored.SourceControlAi.Enabled != nil {
					aiEnabled = *stored.SourceControlAi.Enabled
				}
				req.Agent = stored.SourceControlAi.Agent
				req.PreferredAgent = stored.DefaultAgentID
				req.Model = strings.TrimSpace(stored.SourceControlAi.Model)
				req.Effort = strings.TrimSpace(stored.SourceControlAi.Effort)
				req.CustomPrompt = strings.TrimSpace(stored.SourceControlAi.CustomPrompt)
			}
		}
	}
	if !aiEnabled {
		return ""
	}
	agentID, cliPath, err := s.resolveCommitMessageAgent(req.Agent, req.PreferredAgent)
	if err != nil {
		return ""
	}

	model := strings.TrimSpace(req.Model)
	if strings.EqualFold(model, "default") || strings.EqualFold(model, "auto") {
		model = ""
	}
	effort := strings.ToLower(strings.TrimSpace(req.Effort))
	if effort == "" || effort == "default" || effort == "auto" {
		effort = "low"
	}

	aiCtx, cancel := context.WithTimeout(ctx, firstWorkAIGenTimeout)
	defer cancel()

	prompt := buildFirstWorkBranchNamePrompt(firstPrompt, req.CustomPrompt)
	var rawOut string
	switch agentID {
	case "codex":
		rawOut, err = s.runCodexCommitMessage(aiCtx, cwd, cliPath, prompt, model, effort)
	case "antigravity":
		rawOut, err = s.runAntigravityCommitMessage(aiCtx, cwd, cliPath, prompt, model, effort)
	default:
		return ""
	}
	if err != nil {
		return ""
	}
	firstLine := strings.TrimSpace(splitGeneratedCommitMessage(rawOut))
	if idx := strings.IndexByte(firstLine, '\n'); idx >= 0 {
		firstLine = strings.TrimSpace(firstLine[:idx])
	}
	firstLine = strings.Trim(firstLine, "`\"' ")
	return projects.SanitizeBranchSlug(firstLine, 4)
}

func resolveUniqueBranchName(ctx context.Context, cwd, slug, currentBranch string) string {
	branchExists := func(cand string) bool {
		if _, err := verifyWorkspaceGitRef(ctx, cwd, "refs/heads/"+cand); err == nil {
			return true
		}
		if _, err := verifyWorkspaceGitRef(ctx, cwd, "refs/remotes/origin/"+cand); err == nil {
			return true
		}
		return false
	}
	for suffix := 1; suffix <= 50; suffix++ {
		cand := slug
		if suffix > 1 {
			cand = fmt.Sprintf("%s-%d", slug, suffix)
		}
		if cand == currentBranch {
			return cand
		}
		if !branchExists(cand) {
			return cand
		}
	}
	return ""
}

func normalizeUIMetaPathKey(p string) string {
	s := strings.TrimSpace(p)
	s = strings.TrimRight(s, `\/`)
	s = strings.ReplaceAll(s, "/", `\`)
	return strings.ToLower(s)
}

// syncWorktreeMetaDisplayNameOnRename updates worktree_meta[key].displayName in SQLite (and broadcasts settings.updated)
// while preserving any custom display name deliberately edited by the user (mirrors Orca's first-work-branch-rename.ts).
func (s *Server) syncWorktreeMetaDisplayNameOnRename(cwd, oldBranch, newBranch string) {
	if s.DB == nil {
		return
	}
	humanized := projects.HumanizeBranchSlug(newBranch)
	if humanized == "" {
		return
	}
	key := normalizeUIMetaPathKey(cwd)
	if key == "" {
		return
	}

	metaMap := make(map[string]map[string]any)
	if raw, ok, err := s.DB.GetSetting("worktree_meta"); err == nil && ok && len(raw) > 0 {
		_ = json.Unmarshal(raw, &metaMap)
	}
	entry := metaMap[key]
	if entry == nil {
		entry = make(map[string]any)
	}
	curDisplay, _ := entry["displayName"].(string)
	curDisplay = strings.TrimSpace(curDisplay)
	if curDisplay != "" &&
		!strings.EqualFold(curDisplay, oldBranch) &&
		!projects.IsAutoGeneratedCreatureBranchName(curDisplay) {
		// User manually renamed this workspace; preserve their custom displayName.
		return
	}
	entry["displayName"] = humanized
	metaMap[key] = entry

	encoded, err := json.Marshal(metaMap)
	if err != nil {
		return
	}
	if err := s.DB.SetSetting("worktree_meta", json.RawMessage(encoded)); err == nil && s.Events != nil {
		s.Events.Publish("settings.updated", map[string]string{"key": "worktree_meta"})
	}
}

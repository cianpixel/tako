package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os/exec"
	"regexp"
	"strings"
	"time"
)

type prCheckItem struct {
	Name       string `json:"name"`
	Status     string `json:"status"`     // COMPLETED, IN_PROGRESS, QUEUED, PENDING
	Conclusion string `json:"conclusion"` // SUCCESS, FAILURE, NEUTRAL, CANCELLED, TIMED_OUT, SKIPPED, ""
	DetailsURL string `json:"details_url,omitempty"`
	Workflow   string `json:"workflow,omitempty"`
}

type prInfo struct {
	Number         int           `json:"number"`
	Title          string        `json:"title"`
	Body           string        `json:"body,omitempty"`
	URL            string        `json:"url"`
	State          string        `json:"state"` // OPEN, CLOSED, MERGED
	IsDraft        bool          `json:"is_draft"`
	BaseBranch     string        `json:"base_branch"`
	HeadBranch     string        `json:"head_branch"`
	Mergeable      string        `json:"mergeable,omitempty"`       // MERGEABLE, CONFLICTING, UNKNOWN
	ReviewDecision string        `json:"review_decision,omitempty"` // APPROVED, CHANGES_REQUESTED, REVIEW_REQUIRED, ""
	Additions      int           `json:"additions"`
	Deletions      int           `json:"deletions"`
	ChangedFiles   int           `json:"changed_files"`
	UpdatedAt      string        `json:"updated_at,omitempty"`
	Checks         []prCheckItem `json:"checks"`
}

type workspacePRResponse struct {
	IsGit            bool               `json:"is_git"`
	Branch           string             `json:"branch"`
	DefaultBranch    string             `json:"default_branch"`
	IsDefaultBranch  bool               `json:"is_default_branch"`
	Upstream         string             `json:"upstream,omitempty"`
	AheadOfDefault   int                `json:"ahead_of_default"`
	BehindDefault    int                `json:"behind_default"`
	DirtyCount       int                `json:"dirty_count"`
	RemoteWebURL     string             `json:"remote_web_url,omitempty"`
	CompareURL       string             `json:"compare_url,omitempty"`
	GHInstalled      bool               `json:"gh_installed"`
	GHAuthenticated  bool               `json:"gh_authenticated"`
	GHError          string             `json:"gh_error,omitempty"`
	PR               *prInfo            `json:"pr,omitempty"`
	RecentCommits    []gitCommitSummary `json:"recent_commits"`
}

func runGHCommand(ctx context.Context, cwd string, args ...string) (string, string, error) {
	cctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	cmd := exec.CommandContext(cctx, "gh", args...)
	cmd.Dir = cwd
	var outBuf, errBuf strings.Builder
	cmd.Stdout = &outBuf
	cmd.Stderr = &errBuf
	err := cmd.Run()
	return outBuf.String(), errBuf.String(), err
}

func detectDefaultBranch(ctx context.Context, cwd string) string {
	// 1. Try origin/HEAD symbolic ref (e.g. refs/remotes/origin/main)
	if out, _, err := runGitCommand(ctx, cwd, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"); err == nil {
		b := strings.TrimSpace(out)
		b = strings.TrimPrefix(b, "origin/")
		if b != "" {
			return b
		}
	}
	// 2. Fallback to local main or master if present
	for _, candidate := range []string{"main", "master"} {
		if _, _, err := runGitCommand(ctx, cwd, "show-ref", "--verify", "--quiet", "refs/heads/"+candidate); err == nil {
			return candidate
		}
		if _, _, err := runGitCommand(ctx, cwd, "show-ref", "--verify", "--quiet", "refs/remotes/origin/"+candidate); err == nil {
			return candidate
		}
	}
	return "main"
}

var sshRemoteRe = regexp.MustCompile(`^git@([^:]+):(.+?)(?:\.git)?$`)

func parseRemoteWebURL(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if m := sshRemoteRe.FindStringSubmatch(s); len(m) == 3 {
		return "https://" + m[1] + "/" + strings.TrimSuffix(m[2], ".git")
	}
	if strings.HasPrefix(s, "ssh://") {
		if u, err := url.Parse(s); err == nil && u.Host != "" {
			p := strings.TrimSuffix(strings.TrimPrefix(u.Path, "/"), ".git")
			return "https://" + u.Host + "/" + p
		}
	}
	if strings.HasPrefix(s, "http://") || strings.HasPrefix(s, "https://") {
		if u, err := url.Parse(s); err == nil && u.Host != "" {
			u.User = nil
			u.Path = strings.TrimSuffix(u.Path, ".git")
			return strings.TrimRight(u.String(), "/")
		}
	}
	return ""
}

func buildCompareURL(remoteWebURL, baseBranch, headBranch string) string {
	if remoteWebURL == "" || baseBranch == "" || headBranch == "" || baseBranch == headBranch {
		return ""
	}
	lower := strings.ToLower(remoteWebURL)
	if strings.Contains(lower, "gitlab") {
		return fmt.Sprintf("%s/-/merge_requests/new?merge_request[source_branch]=%s&merge_request[target_branch]=%s",
			remoteWebURL, url.QueryEscape(headBranch), url.QueryEscape(baseBranch))
	}
	return fmt.Sprintf("%s/compare/%s...%s?expand=1",
		remoteWebURL, url.PathEscape(baseBranch), url.PathEscape(headBranch))
}

func parseGHPRViewJSON(raw string) (*prInfo, error) {
	var data struct {
		Number            int    `json:"number"`
		Title             string `json:"title"`
		Body              string `json:"body"`
		URL               string `json:"url"`
		State             string `json:"state"`
		IsDraft           bool   `json:"isDraft"`
		BaseRefName       string `json:"baseRefName"`
		HeadRefName       string `json:"headRefName"`
		Mergeable         string `json:"mergeable"`
		ReviewDecision    string `json:"reviewDecision"`
		Additions         int    `json:"additions"`
		Deletions         int    `json:"deletions"`
		ChangedFiles      int    `json:"changedFiles"`
		UpdatedAt         string `json:"updatedAt"`
		StatusCheckRollup []struct {
			Typename     string `json:"__typename"`
			Name         string `json:"name"`
			Context      string `json:"context"`
			Status       string `json:"status"`
			State        string `json:"state"`
			Conclusion   string `json:"conclusion"`
			DetailsURL   string `json:"detailsUrl"`
			TargetURL    string `json:"targetUrl"`
			WorkflowName string `json:"workflowName"`
		} `json:"statusCheckRollup"`
	}
	if err := json.Unmarshal([]byte(raw), &data); err != nil {
		return nil, err
	}
	checks := make([]prCheckItem, 0, len(data.StatusCheckRollup))
	for _, item := range data.StatusCheckRollup {
		name := item.Name
		if name == "" {
			name = item.Context
		}
		if name == "" {
			continue
		}
		status := strings.ToUpper(strings.TrimSpace(item.Status))
		conclusion := strings.ToUpper(strings.TrimSpace(item.Conclusion))
		if status == "" && item.State != "" {
			st := strings.ToUpper(strings.TrimSpace(item.State))
			switch st {
			case "SUCCESS":
				status = "COMPLETED"
				conclusion = "SUCCESS"
			case "FAILURE", "ERROR":
				status = "COMPLETED"
				conclusion = "FAILURE"
			default:
				status = "IN_PROGRESS"
			}
		}
		detailsURL := item.DetailsURL
		if detailsURL == "" {
			detailsURL = item.TargetURL
		}
		checks = append(checks, prCheckItem{
			Name:       name,
			Status:     status,
			Conclusion: conclusion,
			DetailsURL: detailsURL,
			Workflow:   item.WorkflowName,
		})
	}
	return &prInfo{
		Number:         data.Number,
		Title:          data.Title,
		Body:           data.Body,
		URL:            data.URL,
		State:          strings.ToUpper(data.State),
		IsDraft:        data.IsDraft,
		BaseBranch:     data.BaseRefName,
		HeadBranch:     data.HeadRefName,
		Mergeable:      strings.ToUpper(data.Mergeable),
		ReviewDecision: strings.ToUpper(data.ReviewDecision),
		Additions:      data.Additions,
		Deletions:      data.Deletions,
		ChangedFiles:   data.ChangedFiles,
		UpdatedAt:      data.UpdatedAt,
		Checks:         checks,
	}, nil
}

func (s *Server) handleWorkspacePR(w http.ResponseWriter, r *http.Request) {
	cwd := r.URL.Query().Get("cwd")
	resp := workspacePRResponse{
		RecentCommits: []gitCommitSummary{},
	}
	absRoot, _, err := resolveSafeWorkspacePath(cwd, "")
	if err != nil {
		writeJSON(w, http.StatusOK, resp)
		return
	}

	st := parseGitPorcelainStatus(r.Context(), absRoot)
	resp.IsGit = st.IsGit
	resp.Branch = st.Branch
	resp.Upstream = st.Upstream
	resp.DirtyCount = len(st.Staged) + len(st.Unstaged) + len(st.Untracked)
	if !st.IsGit {
		writeJSON(w, http.StatusOK, resp)
		return
	}

	resp.DefaultBranch = detectDefaultBranch(r.Context(), absRoot)
	resp.IsDefaultBranch = st.Branch != "" && (st.Branch == resp.DefaultBranch || st.Branch == "main" || st.Branch == "master")

	if remoteOut, _, rErr := runGitCommand(r.Context(), absRoot, "remote", "get-url", "origin"); rErr == nil {
		resp.RemoteWebURL = parseRemoteWebURL(remoteOut)
		resp.CompareURL = buildCompareURL(resp.RemoteWebURL, resp.DefaultBranch, st.Branch)
	}

	// Count commits ahead/behind default branch if on a feature branch
	if !resp.IsDefaultBranch && st.Branch != "" && resp.DefaultBranch != "" {
		baseRef := resp.DefaultBranch
		if _, _, err := runGitCommand(r.Context(), absRoot, "show-ref", "--verify", "--quiet", "refs/remotes/origin/"+resp.DefaultBranch); err == nil {
			baseRef = "origin/" + resp.DefaultBranch
		}
		if cntOut, _, cntErr := runGitCommand(r.Context(), absRoot, "rev-list", "--left-right", "--count", baseRef+"...HEAD"); cntErr == nil {
			parts := strings.Fields(strings.TrimSpace(cntOut))
			if len(parts) == 2 {
				_, _ = fmt.Sscanf(parts[0], "%d", &resp.BehindDefault)
				_, _ = fmt.Sscanf(parts[1], "%d", &resp.AheadOfDefault)
			}
		}
		// List commits unique to this feature branch (up to 8)
		if logOut, _, logErr := runGitCommand(r.Context(), absRoot, "log", "-n", "8", baseRef+"..HEAD", "--pretty=format:%h\t%s\t%an\t%cr"); logErr == nil {
			for _, line := range strings.Split(strings.ReplaceAll(logOut, "\r\n", "\n"), "\n") {
				if strings.TrimSpace(line) == "" {
					continue
				}
				parts := strings.SplitN(line, "\t", 4)
				if len(parts) == 4 {
					resp.RecentCommits = append(resp.RecentCommits, gitCommitSummary{
						Hash:    parts[0],
						Subject: parts[1],
						Author:  parts[2],
						RelTime: parts[3],
					})
				}
			}
		}
	}

	// Only probe GitHub CLI when on a feature branch (avoids unnecessary subprocess cost on default branch)
	if !resp.IsDefaultBranch {
		if _, lookErr := exec.LookPath("gh"); lookErr == nil {
			resp.GHInstalled = true
			out, errOut, ghErr := runGHCommand(
				r.Context(),
				absRoot,
				"pr", "view",
				"--json", "number,title,body,url,state,isDraft,baseRefName,headRefName,mergeable,reviewDecision,additions,deletions,changedFiles,updatedAt,statusCheckRollup",
			)
			if ghErr == nil {
				resp.GHAuthenticated = true
				if pr, parseErr := parseGHPRViewJSON(out); parseErr == nil {
					resp.PR = pr
				}
			} else {
				errLower := strings.ToLower(errOut)
				if strings.Contains(errLower, "no pull requests found") || strings.Contains(errLower, "could not find") {
					resp.GHAuthenticated = true
				} else if strings.Contains(errLower, "auth login") || strings.Contains(errLower, "not logged into") {
					resp.GHAuthenticated = false
					resp.GHError = "GitHub CLI is not authenticated. Run 'gh auth login' to manage PRs and CI checks."
				} else {
					resp.GHAuthenticated = true
					msg := strings.TrimSpace(errOut)
					if msg != "" {
						resp.GHError = msg
					}
				}
			}
		}
	}

	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleWorkspacePRCreate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		CWD   string `json:"cwd"`
		Title string `json:"title"`
		Body  string `json:"body"`
		Base  string `json:"base"`
		Draft bool   `json:"draft"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", "Invalid request body")
		return
	}
	absRoot, _, err := resolveSafeWorkspacePath(body.CWD, "")
	if err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_CWD", err.Error())
		return
	}
	if _, lookErr := exec.LookPath("gh"); lookErr != nil {
		writeErr(w, http.StatusBadRequest, "GH_NOT_INSTALLED", "GitHub CLI (gh) is not installed on this machine")
		return
	}
	title := strings.TrimSpace(body.Title)
	if title == "" {
		writeErr(w, http.StatusBadRequest, "TITLE_REQUIRED", "Pull request title is required")
		return
	}

	// Ensure current branch is pushed to origin before creating PR
	st := parseGitPorcelainStatus(r.Context(), absRoot)
	if st.Branch != "" && st.Upstream == "" {
		if _, errOut, pushErr := runGitCommand(r.Context(), absRoot, "push", "-u", "origin", st.Branch); pushErr != nil {
			writeErr(w, http.StatusBadRequest, "PUSH_FAILED", strings.TrimSpace(errOut))
			return
		}
	}

	args := []string{"pr", "create", "--title", title, "--body", body.Body}
	if strings.TrimSpace(body.Base) != "" {
		args = append(args, "--base", strings.TrimSpace(body.Base))
	}
	if body.Draft {
		args = append(args, "--draft")
	}
	out, errOut, ghErr := runGHCommand(r.Context(), absRoot, args...)
	if ghErr != nil {
		msg := strings.TrimSpace(errOut)
		if msg == "" {
			msg = ghErr.Error()
		}
		writeErr(w, http.StatusBadRequest, "PR_CREATE_FAILED", msg)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]string{
		"url": strings.TrimSpace(out),
	})
}

func (s *Server) handleWorkspacePRMerge(w http.ResponseWriter, r *http.Request) {
	var body struct {
		CWD    string `json:"cwd"`
		Method string `json:"method"` // "squash" (default) | "merge" | "rebase"
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", "Invalid request body")
		return
	}
	absRoot, _, err := resolveSafeWorkspacePath(body.CWD, "")
	if err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_CWD", err.Error())
		return
	}
	if _, lookErr := exec.LookPath("gh"); lookErr != nil {
		writeErr(w, http.StatusBadRequest, "GH_NOT_INSTALLED", "GitHub CLI (gh) is not installed on this machine")
		return
	}
	flag := "--squash"
	switch strings.ToLower(strings.TrimSpace(body.Method)) {
	case "merge":
		flag = "--merge"
	case "rebase":
		flag = "--rebase"
	}
	out, errOut, ghErr := runGHCommand(r.Context(), absRoot, "pr", "merge", flag)
	if ghErr != nil {
		msg := strings.TrimSpace(errOut)
		if msg == "" {
			msg = ghErr.Error()
		}
		writeErr(w, http.StatusBadRequest, "PR_MERGE_FAILED", msg)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{
		"status": "merged",
		"output": strings.TrimSpace(out),
	})
}

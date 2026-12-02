package api

import (
	"context"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"
)

const (
	maxDiffCacheEntries     = 64
	maxDiffCacheEntryBytes  = 2 * 1024 * 1024
	maxDiffCacheTotalBytes  = 12 * 1024 * 1024
	racyTimestampGuardNanos = int64(time.Second)
)

type diffStamp struct {
	value     string
	immutable bool
	settled   bool
}

type diffCacheEntry struct {
	key   string
	stamp string
	resp  gitFileDiffResponse
	bytes int
}

type settledDiffLRU struct {
	mu          sync.Mutex
	entries     []*diffCacheEntry
	byKey       map[string]*diffCacheEntry
	retained    int
	generation  uint64
}

var globalSettledDiffCache = &settledDiffLRU{
	byKey: make(map[string]*diffCacheEntry),
}

func (c *settledDiffLRU) BeginRead() uint64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.generation
}

func (c *settledDiffLRU) InvalidateAll() {
	c.mu.Lock()
	c.entries = nil
	c.byKey = make(map[string]*diffCacheEntry)
	c.retained = 0
	c.generation++
	c.mu.Unlock()
}

func (c *settledDiffLRU) Get(key string, st diffStamp) (gitFileDiffResponse, bool) {
	if st.value == "" {
		return gitFileDiffResponse{}, false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	ent, ok := c.byKey[key]
	if !ok || ent.stamp != st.value {
		return gitFileDiffResponse{}, false
	}
	// Promote to MRU end
	for i, item := range c.entries {
		if item == ent {
			c.entries = append(c.entries[:i], c.entries[i+1:]...)
			c.entries = append(c.entries, ent)
			break
		}
	}
	return ent.resp, true
}

func (c *settledDiffLRU) Put(key string, st diffStamp, resp gitFileDiffResponse, readGen uint64) {
	if st.value == "" || (!st.immutable && !st.settled) {
		return
	}
	entryBytes := len(resp.Original) + len(resp.Modified) + len(resp.UnifiedDiff) + 128
	if entryBytes > maxDiffCacheEntryBytes {
		return
	}

	c.mu.Lock()
	defer c.mu.Unlock()
	// Decline stale writes if a mutation invalidated the cache while non-immutable read ran
	if !st.immutable && readGen != c.generation {
		return
	}

	if old, exists := c.byKey[key]; exists {
		c.retained -= old.bytes
		delete(c.byKey, key)
		for i, item := range c.entries {
			if item == old {
				c.entries = append(c.entries[:i], c.entries[i+1:]...)
				break
			}
		}
	}

	ent := &diffCacheEntry{
		key:   key,
		stamp: st.value,
		resp:  resp,
		bytes: entryBytes,
	}
	c.entries = append(c.entries, ent)
	c.byKey[key] = ent
	c.retained += entryBytes

	for len(c.entries) > maxDiffCacheEntries || c.retained > maxDiffCacheTotalBytes {
		oldest := c.entries[0]
		c.entries = c.entries[1:]
		delete(c.byKey, oldest.key)
		c.retained -= oldest.bytes
	}
}

func invalidateSettledDiffCache() {
	globalSettledDiffCache.InvalidateAll()
}

// Singleflight coalescing for identical in-flight file-diff requests
type inFlightFileDiff struct {
	done chan struct{}
	resp gitFileDiffResponse
	err  error
}

var (
	inFlightDiffMu sync.Mutex
	inFlightDiffs  = make(map[string]*inFlightFileDiff)
)

func runCoalescedFileDiff(key string, fn func() (gitFileDiffResponse, error)) (gitFileDiffResponse, error) {
	inFlightDiffMu.Lock()
	if existing := inFlightDiffs[key]; existing != nil {
		inFlightDiffMu.Unlock()
		<-existing.done
		return existing.resp, existing.err
	}
	call := &inFlightFileDiff{done: make(chan struct{})}
	inFlightDiffs[key] = call
	inFlightDiffMu.Unlock()

	resp, err := fn()
	call.resp = resp
	call.err = err
	close(call.done)

	inFlightDiffMu.Lock()
	delete(inFlightDiffs, key)
	inFlightDiffMu.Unlock()
	return resp, err
}

// Immutable DAG caches for commit parent & merge-base OID lookups (commit graph edges never mutate)
var (
	commitGraphCacheMu sync.RWMutex
	commitParentMap    = make(map[string]string) // commitOID -> parent1OID ("" for root commit)
	mergeBaseMap       = make(map[string]string) // baseOID+".."+headOID -> mergeBaseOID
)

func getCachedCommitParent(ctx context.Context, absRoot, commitOID string) string {
	commitGraphCacheMu.RLock()
	p, ok := commitParentMap[commitOID]
	commitGraphCacheMu.RUnlock()
	if ok {
		return p
	}
	parentOut, _, err := runGitReadOnlyCommand(ctx, absRoot, "rev-parse", "--verify", commitOID+"^1")
	parentOID := ""
	if err == nil {
		cand := strings.TrimSpace(parentOut)
		if isFullHexOID(cand) {
			parentOID = strings.ToLower(cand)
		}
	}
	commitGraphCacheMu.Lock()
	if len(commitParentMap) > 1024 {
		commitParentMap = make(map[string]string)
	}
	commitParentMap[commitOID] = parentOID
	commitGraphCacheMu.Unlock()
	return parentOID
}

func getCachedMergeBase(ctx context.Context, absRoot, baseOID, headOID string) (string, error) {
	if baseOID == headOID {
		return baseOID, nil
	}
	cacheKey := baseOID + ".." + headOID
	commitGraphCacheMu.RLock()
	mb, ok := mergeBaseMap[cacheKey]
	commitGraphCacheMu.RUnlock()
	if ok {
		return mb, nil
	}
	out, stderr, err := runGitReadOnlyCommand(ctx, absRoot, "merge-base", baseOID, headOID)
	if err != nil {
		return "", errorsFromGit(stderr, err)
	}
	mbOID := strings.ToLower(strings.TrimSpace(out))
	if isFullHexOID(mbOID) {
		commitGraphCacheMu.Lock()
		if len(mergeBaseMap) > 1024 {
			mergeBaseMap = make(map[string]string)
		}
		mergeBaseMap[cacheKey] = mbOID
		commitGraphCacheMu.Unlock()
	}
	return mbOID, nil
}

// resolveCommittedDiffEndpoints resolves (baseOID, headOID) for committed/branch diffs with zero
// full-repo `git diff --name-status` or `git diff --numstat` overhead.
func resolveCommittedDiffEndpoints(
	ctx context.Context,
	absRoot string,
	baseOIDHint string,
	headOIDHint string,
	baseRef string,
	commitRef string,
) (baseOID string, headOID string, err error) {
	if (baseOIDHint != "" || commitRef != "") && isFullHexOID(headOIDHint) && (baseOIDHint == "" || isFullHexOID(baseOIDHint)) {
		return strings.ToLower(baseOIDHint), strings.ToLower(headOIDHint), nil
	}
	dirs, hasDirs := resolveGitDirs(absRoot)

	resolveRef := func(ref string) (string, error) {
		if isFullHexOID(ref) {
			return strings.ToLower(ref), nil
		}
		if hasDirs {
			if oid, ok := readRefOIDFast(dirs, ref); ok {
				return oid, nil
			}
		}
		oid, vErr := verifyWorkspaceGitRef(ctx, absRoot, ref)
		if vErr != nil {
			return "", vErr
		}
		return strings.ToLower(oid), nil
	}

	if commitRef != "" {
		oid, cErr := resolveRef(commitRef)
		if cErr != nil {
			return "", "", cErr
		}
		if isFullHexOID(baseOIDHint) {
			return strings.ToLower(baseOIDHint), oid, nil
		}
		parentOID := getCachedCommitParent(ctx, absRoot, oid)
		return parentOID, oid, nil
	}

	head, hErr := resolveRef("HEAD")
	if hErr != nil {
		return "", "", hErr
	}
	if isFullHexOID(baseOIDHint) {
		return strings.ToLower(baseOIDHint), head, nil
	}
	if baseRef == "" {
		baseRef = resolveWorkspaceDefaultCompareBase(ctx, absRoot, head)
		if baseRef == "" {
			baseRef = "@{upstream}"
		}
	}
	resolvedBase, bErr := resolveRef(baseRef)
	if bErr != nil {
		return "HEAD~1", head, nil
	}
	mb, mbErr := getCachedMergeBase(ctx, absRoot, resolvedBase, head)
	if mbErr != nil {
		return resolvedBase, head, nil
	}
	return mb, head, nil
}

func computeWorkspaceDiffStamp(
	absRoot string,
	targetFile string,
	staged bool,
	untracked bool,
	committed bool,
	committedBaseOID string,
	committedHeadOID string,
	omitPatch bool,
) diffStamp {
	if committed {
		if isFullHexOID(committedHeadOID) && (committedBaseOID == "" || isFullHexOID(committedBaseOID)) {
			return diffStamp{
				value:     fmt.Sprintf("commit:%s..%s:p=%v", committedBaseOID, committedHeadOID, omitPatch),
				immutable: true,
				settled:   true,
			}
		}
		return diffStamp{}
	}

	dirs, ok := resolveGitDirs(absRoot)
	if !ok {
		return diffStamp{}
	}
	nowNs := time.Now().UnixNano()
	headOID, _ := readRefOIDFast(dirs, "HEAD")
	idx := statGitIndex(dirs.worktreeGitDir)
	indexSettled := idx.mtimeNs == 0 || (nowNs-idx.mtimeNs > racyTimestampGuardNanos && idx.mtimeNs <= nowNs)

	if staged {
		return diffStamp{
			value:   fmt.Sprintf("staged:h=%s:i=%d/%d:p=%v", headOID, idx.mtimeNs, idx.size, omitPatch),
			settled: headOID != "" && indexSettled,
		}
	}

	info, err := os.Stat(targetFile)
	if err != nil {
		if os.IsNotExist(err) {
			return diffStamp{
				value:   fmt.Sprintf("wt-missing:h=%s:i=%d/%d:u=%v:p=%v", headOID, idx.mtimeNs, idx.size, untracked, omitPatch),
				settled: indexSettled,
			}
		}
		return diffStamp{}
	}
	if info.IsDir() {
		// Submodule directory — never reuse from parent repo stamp
		return diffStamp{}
	}
	fMtime := info.ModTime().UnixNano()
	fileSettled := nowNs-fMtime > racyTimestampGuardNanos && fMtime <= nowNs
	return diffStamp{
		value: fmt.Sprintf(
			"wt:h=%s:i=%d/%d:f=%d/%d:u=%v:p=%v",
			headOID,
			idx.mtimeNs,
			idx.size,
			fMtime,
			info.Size(),
			untracked,
			omitPatch,
		),
		settled: indexSettled && fileSettled,
	}
}

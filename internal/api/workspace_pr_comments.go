package api

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
)

type prDiscussionEntry struct {
	ID          string `json:"id"`
	Body        string `json:"body"`
	URL         string `json:"url"`
	CreatedAt   string `json:"createdAt"`
	SubmittedAt string `json:"submittedAt,omitempty"`
	State       string `json:"state,omitempty"`
	Author      struct {
		Login string `json:"login"`
	} `json:"author"`
}

func (s *Server) handleWorkspacePRComments(w http.ResponseWriter, r *http.Request) {
	root, _, err := resolveSafeWorkspacePath(r.URL.Query().Get("cwd"), "")
	if err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_CWD", err.Error())
		return
	}
	number, err := strconv.Atoi(r.URL.Query().Get("number"))
	if err != nil || number < 1 || number > 10000000 {
		writeErr(w, http.StatusBadRequest, "INVALID_PR", "Invalid pull request number")
		return
	}
	out, details, err := runGHCommand(r.Context(), root, "pr", "view", strconv.Itoa(number), "--json", "comments,reviews")
	if err != nil {
		writeErr(w, http.StatusBadRequest, "PR_COMMENTS_FAILED", strings.TrimSpace(details))
		return
	}
	var discussion struct {
		Comments []prDiscussionEntry `json:"comments"`
		Reviews  []prDiscussionEntry `json:"reviews"`
	}
	if err := json.Unmarshal([]byte(out), &discussion); err != nil {
		writeErr(w, http.StatusBadGateway, "INVALID_PR_COMMENTS", "Could not read the pull request discussion")
		return
	}
	writeJSON(w, http.StatusOK, discussion)
}

func (s *Server) handleWorkspacePRCommentCreate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		CWD    string `json:"cwd"`
		Number int    `json:"number"`
		Body   string `json:"body"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 128*1024)
	if json.NewDecoder(r.Body).Decode(&body) != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", "Invalid comment request")
		return
	}
	text := strings.TrimSpace(body.Body)
	if body.Number < 1 || body.Number > 10000000 || text == "" || len(text) > 65536 || strings.ContainsRune(text, 0) {
		writeErr(w, http.StatusBadRequest, "INVALID_COMMENT", "Enter a comment up to 64 KB and a valid pull request number")
		return
	}
	root, _, err := resolveSafeWorkspacePath(body.CWD, "")
	if err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_CWD", err.Error())
		return
	}
	out, details, err := runGHCommand(r.Context(), root, "pr", "comment", strconv.Itoa(body.Number), "--body", text)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "PR_COMMENT_FAILED", strings.TrimSpace(details))
		return
	}
	writeJSON(w, http.StatusCreated, map[string]string{"url": strings.TrimSpace(out)})
}

package api

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestPRCommentRejectsOversizedOrInvalidPayloadBeforeCLI(t *testing.T) {
	for _, body := range []any{
		map[string]any{"number": 1, "body": strings.Repeat("x", 65537)},
		map[string]any{"number": 1, "body": "text\x00injection"},
		map[string]any{"number": 0, "body": "comment"},
		map[string]any{"number": 10000001, "body": "comment"},
		map[string]any{"number": 1, "body": "   "},
	} {
		payload, _ := json.Marshal(body)
		recorder := httptest.NewRecorder()
		(&Server{}).handleWorkspacePRCommentCreate(recorder, httptest.NewRequest("POST", "/", strings.NewReader(string(payload))))
		if recorder.Code != 400 || !strings.Contains(recorder.Body.String(), "INVALID_COMMENT") {
			t.Fatalf("invalid comment accepted: %d %s", recorder.Code, recorder.Body.String())
		}
	}
	recorder := httptest.NewRecorder()
	(&Server{}).handleWorkspacePRCommentCreate(recorder, httptest.NewRequest("POST", "/", strings.NewReader(`{"number":1,"body":"`+strings.Repeat("x", 130*1024)+`"}`)))
	if recorder.Code != 400 || !strings.Contains(recorder.Body.String(), "INVALID_JSON") {
		t.Fatal("request body limit was not enforced")
	}
}

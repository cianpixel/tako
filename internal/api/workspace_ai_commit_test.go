package api

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestCommitMessageCleanAndSplit(t *testing.T) {
	cases := []struct {
		name string
		raw  string
		want string
	}{
		{
			name: "plain subject with trailing period",
			raw:  "Add AI commit message generator.\n",
			want: "Add AI commit message generator",
		},
		{
			name: "fenced output with preamble and body",
			raw:  "Generating...\n```text\nFix hook stdin blocking.\n\n- Add 300ms read timeout\n- Prevent hung background hooks\n```",
			want: "Fix hook stdin blocking\n\n- Add 300ms read timeout\n- Prevent hung background hooks",
		},
		{
			name: "reasoning tag stripped",
			raw:  "<think>Analyzing diff...</think>\n- Refactor terminal paste handler.",
			want: "Refactor terminal paste handler",
		},
		{
			name: "empty output",
			raw:  "   \n\t  ",
			want: "",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := splitGeneratedCommitMessage(tc.raw)
			if got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
	}
}

func TestCommitMessageTruncateDiffFairly(t *testing.T) {
	huge := "diff --git a/big.lock b/big.lock\n" + strings.Repeat("+line\n", 500)
	small := "\ndiff --git a/main.go b/main.go\n+fmt.Println(\"hi\")\n"
	out := truncateDiffForPrompt(huge+small, 400)
	if len(out) > 400 {
		t.Fatalf("truncated diff exceeded budget: %d > 400", len(out))
	}
	if !strings.Contains(out, "diff --git a/main.go b/main.go") {
		t.Fatalf("expected small file section to be preserved, got:\n%s", out)
	}
	if !strings.Contains(out, "diff truncated") {
		t.Fatalf("expected truncation marker in huge file section")
	}
}

func TestCommitMessageParseAntigravityStream(t *testing.T) {
	ndjson := strings.Join([]string{
		`{"event":"init"}`,
		`{"event":"result","result":{"status":"SUCCESS","response":"Add AI commit message generation."}}`,
	}, "\n")
	got, err := parseAntigravityStreamOutput(ndjson)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if got != "Add AI commit message generation." {
		t.Fatalf("got %q", got)
	}

	errStream := `{"event":"result","result":{"status":"ERROR","response":"","error":"quota exceeded"}}`
	if _, err := parseAntigravityStreamOutput(errStream); err == nil || !strings.Contains(err.Error(), "quota exceeded") {
		t.Fatalf("expected quota exceeded error, got %v", err)
	}
}

func TestCommitMessageUTF8SafeTruncation(t *testing.T) {
	// Vietnamese multi-byte string: each accented character is 2-3 UTF-8 bytes.
	sample := "Cập nhật giao diện Tiếng Việt 🚀 và kiểm tra cắt chuỗi an toàn"
	for limit := 1; limit <= len(sample); limit++ {
		got := trimUTF8Prefix(sample, limit)
		if !utf8.ValidString(got) {
			t.Fatalf("trimUTF8Prefix(limit=%d) produced invalid UTF-8: %q", limit, got)
		}
		if len(got) > limit {
			t.Fatalf("trimUTF8Prefix(limit=%d) exceeded byte limit: %d", limit, len(got))
		}
	}
}

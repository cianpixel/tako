package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestWorkspaceFileRawHttpRangeAndMimeTypes(t *testing.T) {
	tmp := t.TempDir()
	videoPath := filepath.Join(tmp, "demo.mp4")
	payload := []byte("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz")
	if err := os.WriteFile(videoPath, payload, 0o644); err != nil {
		t.Fatalf("write video: %v", err)
	}
	pdfPath := filepath.Join(tmp, "spec.pdf")
	if err := os.WriteFile(pdfPath, []byte("%PDF-1.7\nhello\n"), 0o644); err != nil {
		t.Fatalf("write pdf: %v", err)
	}

	srv := &Server{Events: NewEventBus()}

	// 1. Full 200 response with Accept-Ranges: bytes and video/mp4 MIME
	q := url.Values{"cwd": {tmp}, "path": {"demo.mp4"}}
	reqFull := httptest.NewRequest(http.MethodGet, "/api/v1/workspace/file/raw?"+q.Encode(), nil)
	recFull := httptest.NewRecorder()
	srv.handleWorkspaceFileRaw(recFull, reqFull)
	if recFull.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", recFull.Code)
	}
	if ct := recFull.Header().Get("Content-Type"); ct != "video/mp4" {
		t.Fatalf("expected video/mp4 Content-Type, got %q", ct)
	}
	if ar := recFull.Header().Get("Accept-Ranges"); ar != "bytes" {
		t.Fatalf("expected Accept-Ranges=bytes, got %q", ar)
	}
	if !bytes.Equal(recFull.Body.Bytes(), payload) {
		t.Fatalf("unexpected full body")
	}

	// 2. Partial 206 Range request (bytes=10-19)
	reqRange := httptest.NewRequest(http.MethodGet, "/api/v1/workspace/file/raw?"+q.Encode(), nil)
	reqRange.Header.Set("Range", "bytes=10-19")
	recRange := httptest.NewRecorder()
	srv.handleWorkspaceFileRaw(recRange, reqRange)
	if recRange.Code != http.StatusPartialContent {
		t.Fatalf("expected 206 Partial Content, got %d", recRange.Code)
	}
	if got := recRange.Body.String(); got != "ABCDEFGHIJ" {
		t.Fatalf("expected range slice 'ABCDEFGHIJ', got %q", got)
	}
	if cr := recRange.Header().Get("Content-Range"); cr != "bytes 10-19/62" {
		t.Fatalf("expected Content-Range 'bytes 10-19/62', got %q", cr)
	}

	// 3. Invalid 416 Range request
	reqBad := httptest.NewRequest(http.MethodGet, "/api/v1/workspace/file/raw?"+q.Encode(), nil)
	reqBad.Header.Set("Range", "bytes=999-1200")
	recBad := httptest.NewRecorder()
	srv.handleWorkspaceFileRaw(recBad, reqBad)
	if recBad.Code != http.StatusRequestedRangeNotSatisfiable {
		t.Fatalf("expected 416 Range Not Satisfiable, got %d", recBad.Code)
	}

	// 4. PDF inline disposition
	qPdf := url.Values{"cwd": {tmp}, "path": {"spec.pdf"}}
	reqPdf := httptest.NewRequest(http.MethodGet, "/api/v1/workspace/file/raw?"+qPdf.Encode(), nil)
	recPdf := httptest.NewRecorder()
	srv.handleWorkspaceFileRaw(recPdf, reqPdf)
	if recPdf.Code != http.StatusOK {
		t.Fatalf("expected 200 for PDF, got %d", recPdf.Code)
	}
	if ct := recPdf.Header().Get("Content-Type"); ct != "application/pdf" {
		t.Fatalf("expected application/pdf, got %q", ct)
	}
	if cd := recPdf.Header().Get("Content-Disposition"); cd != "inline" {
		t.Fatalf("expected Content-Disposition=inline, got %q", cd)
	}
}

func TestWorkspaceWriteFileDiskPrecondition(t *testing.T) {
	tmp := t.TempDir()
	filePath := filepath.Join(tmp, "note.txt")
	if err := os.WriteFile(filePath, []byte("initial\n"), 0o644); err != nil {
		t.Fatalf("seed file: %v", err)
	}

	srv := &Server{Events: NewEventBus()}

	// Read initial file with mtime_ms
	q := url.Values{"cwd": {tmp}, "path": {"note.txt"}}
	reqGet := httptest.NewRequest(http.MethodGet, "/api/v1/workspace/file?"+q.Encode(), nil)
	recGet := httptest.NewRecorder()
	srv.handleWorkspaceFile(recGet, reqGet)
	if recGet.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", recGet.Code)
	}
	var loaded workspaceFileContent
	if err := json.Unmarshal(recGet.Body.Bytes(), &loaded); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if loaded.MtimeMs == 0 {
		t.Fatalf("expected non-zero mtime_ms")
	}

	// Simulate external edit changing mtime on disk
	future := time.Now().Add(5 * time.Second)
	if err := os.WriteFile(filePath, []byte("external edit\n"), 0o644); err != nil {
		t.Fatalf("external write: %v", err)
	}
	if err := os.Chtimes(filePath, future, future); err != nil {
		t.Fatalf("chtimes: %v", err)
	}

	// Attempt save with stale expected_mtime_ms -> 409 DISK_CONFLICT
	staleBody, _ := json.Marshal(map[string]any{
		"cwd":               tmp,
		"path":              "note.txt",
		"content":           "my edit\n",
		"expected_mtime_ms": loaded.MtimeMs,
	})
	reqPut := httptest.NewRequest(http.MethodPut, "/api/v1/workspace/file", bytes.NewReader(staleBody))
	recPut := httptest.NewRecorder()
	srv.handleWorkspaceWriteFile(recPut, reqPut)
	if recPut.Code != http.StatusConflict {
		t.Fatalf("expected 409 Conflict on stale mtime, got %d: %s", recPut.Code, recPut.Body.String())
	}

	// Force overwrite succeeds -> 200 with updated mtime_ms
	forceBody, _ := json.Marshal(map[string]any{
		"cwd":               tmp,
		"path":              "note.txt",
		"content":           "forced edit\n",
		"expected_mtime_ms": loaded.MtimeMs,
		"force":             true,
	})
	reqForce := httptest.NewRequest(http.MethodPut, "/api/v1/workspace/file", bytes.NewReader(forceBody))
	recForce := httptest.NewRecorder()
	srv.handleWorkspaceWriteFile(recForce, reqForce)
	if recForce.Code != http.StatusOK {
		t.Fatalf("expected 200 on force overwrite, got %d: %s", recForce.Code, recForce.Body.String())
	}
}

package api

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"testing"
)

func TestWorkspaceImportArchiveAndUndo(t *testing.T) {
	directory := t.TempDir()
	server := &Server{}
	defer server.Close()
	importFiles := func(paths []string, content []string, dirs []string) *httptest.ResponseRecorder {
		t.Helper()
		var body bytes.Buffer
		form := multipart.NewWriter(&body)
		manifest, _ := form.CreateFormField("manifest")
		json.NewEncoder(manifest).Encode(map[string]any{"cwd": directory, "files": paths, "directories": dirs})
		for index, path := range paths {
			part, _ := form.CreateFormFile("file", filepath.Base(path))
			io.WriteString(part, content[index])
		}
		form.Close()
		request := httptest.NewRequest("POST", "/api/v1/workspace/import", &body)
		request.Header.Set("Content-Type", form.FormDataContentType())
		response := httptest.NewRecorder()
		server.handleWorkspaceImport(response, request)
		return response
	}
	if response := importFiles([]string{"bundle/nested/a.txt", "bundle/empty.bin"}, []string{"hello", ""}, []string{"bundle", "bundle/nested", "bundle/empty"}); response.Code != 200 {
		t.Fatalf("import: %d %s", response.Code, response.Body.String())
	}
	request := httptest.NewRequest("GET", "/api/v1/workspace/archive?"+url.Values{"cwd": {directory}, "path": {"bundle"}}.Encode(), nil)
	response := httptest.NewRecorder()
	server.handleWorkspaceArchive(response, request)
	if response.Code != 200 {
		t.Fatalf("archive: %d %s", response.Code, response.Body.String())
	}
	archive, err := zip.NewReader(bytes.NewReader(response.Body.Bytes()), int64(response.Body.Len()))
	if err != nil {
		t.Fatal(err)
	}
	entries := make(map[string]string)
	for _, file := range archive.File {
		reader, err := file.Open()
		if err != nil {
			t.Fatal(err)
		}
		data, _ := io.ReadAll(reader)
		reader.Close()
		entries[file.Name] = string(data)
	}
	if entries["bundle/nested/a.txt"] != "hello" {
		t.Fatalf("archive did not preserve file data: %+v", entries)
	}
	if _, ok := entries["bundle/empty/"]; !ok {
		t.Fatal("archive lost empty folder")
	}
	if response := importFiles([]string{"bundle/nested/a.txt"}, []string{"overwrite"}, nil); response.Code != 409 {
		t.Fatalf("conflict: %d %s", response.Code, response.Body.String())
	}
	data, _ := os.ReadFile(filepath.Join(directory, "bundle", "nested", "a.txt"))
	if string(data) != "hello" {
		t.Fatal("conflicting import overwrote existing data")
	}
	root, _ := os.OpenRoot(directory)
	defer root.Close()
	if _, err := server.workspaceFileOperations().apply(context.Background(), root, workspaceFileOperation{Action: "undo"}); err != nil {
		t.Fatal(err)
	}
	if _, err := root.Lstat("bundle"); !os.IsNotExist(err) {
		t.Fatalf("import was not a single undo operation: %v", err)
	}
	for _, unsafe := range []string{"../outside.txt", "folder/../../outside.txt", ".git/config", "folder/.git/config", "C:/escape.txt"} {
		if response := importFiles([]string{unsafe}, []string{"bad"}, nil); response.Code != 400 {
			t.Fatalf("accepted unsafe upload %q: %d", unsafe, response.Code)
		}
	}
}

func TestWorkspaceDesktopActionsRejectNonLocalRequests(t *testing.T) {
	server := &Server{}
	for _, handler := range []func(*httptest.ResponseRecorder){
		func(response *httptest.ResponseRecorder) {
			server.handleWorkspaceDesktopAction(response, httptest.NewRequest("POST", "/", bytes.NewBufferString(`{}`)))
		},
		func(response *httptest.ResponseRecorder) {
			server.handleWorkspacePaste(response, httptest.NewRequest("POST", "/", bytes.NewBufferString(`{}`)))
		},
	} {
		response := httptest.NewRecorder()
		handler(response)
		if response.Code != 403 {
			t.Fatalf("host GUI action allowed an unauthenticated/local-less request: %d", response.Code)
		}
	}
}

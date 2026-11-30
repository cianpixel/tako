package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
)

type upstreamManifest struct {
	Module  string   `json:"module"`
	Version string   `json:"version"`
	Commit  string   `json:"commit"`
	SHA256  string   `json:"sha256"`
	Files   []string `json:"files"`
}

func (r repository) verifyUpstream() error {
	var metadata upstreamManifest
	if err := readJSON(filepath.Join(r.forkDir(), "upstream.json"), &metadata); err != nil {
		return err
	}
	info, err := command(r.root, "go", "mod", "download", "-json", metadata.Module+"@"+metadata.Version)
	if err != nil {
		return err
	}
	var download struct {
		Zip    string
		Origin struct{ Hash string }
	}
	if err := json.Unmarshal(info, &download); err != nil {
		return err
	}
	data, err := os.ReadFile(download.Zip)
	if err != nil {
		return err
	}
	if err := checked(data, metadata.SHA256); err != nil {
		return err
	}
	if download.Origin.Hash != "" && download.Origin.Hash != metadata.Commit {
		return errors.New("upstream commit differs from pin")
	}
	pattern := regexp.MustCompile(regexp.QuoteMeta(metadata.Module) + `\s+` + regexp.QuoteMeta(metadata.Version) + `\b`)
	for _, path := range []string{r.path("go.mod"), r.path("apps", "desktop", "go.mod")} {
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		if !pattern.Match(data) {
			return fmt.Errorf("module version differs from pin: %s", path)
		}
	}
	archive, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return err
	}
	temp, err := os.MkdirTemp("", "tako-upstream-*")
	if err != nil {
		return err
	}
	// temp is the absolute directory just created by MkdirTemp, never a caller path.
	defer os.RemoveAll(temp)
	managed := append([]string{}, metadata.Files...)
	for _, name := range metadata.Files {
		if !safeName(name) {
			return errors.New("unsafe upstream filename")
		}
		data, err := archiveFile(archive, metadata.Module+"@"+metadata.Version+"/"+name)
		if err != nil {
			return err
		}
		if err := os.WriteFile(filepath.Join(temp, name), canonical(data), 0o600); err != nil {
			return err
		}
	}
	if _, err := command(temp, "git", "init", "-q"); err != nil {
		return err
	}
	patch, err := os.ReadFile(filepath.Join(r.forkDir(), "tako.patch"))
	if err != nil {
		return err
	}
	patchPath := filepath.Join(temp, "tako.patch")
	if err := os.WriteFile(patchPath, canonical(patch), 0o600); err != nil {
		return err
	}
	if _, err := command(temp, "git", "apply", "--check", patchPath); err != nil {
		return err
	}
	if _, err := command(temp, "git", "apply", patchPath); err != nil {
		return err
	}
	managed = append(managed, "conpty_dll_windows.go")
	for _, name := range managed {
		expected, err := os.ReadFile(filepath.Join(temp, name))
		if err != nil {
			return err
		}
		actual, err := os.ReadFile(filepath.Join(r.forkDir(), name))
		if err != nil {
			return err
		}
		if !bytes.Equal(canonical(expected), canonical(actual)) {
			return fmt.Errorf("unrecorded local change: third_party/go-pty/%s", name)
		}
	}
	allowed := append(managed, "tako.patch", "TAKO_PATCHES.md", "upstream.json")
	files, err := os.ReadDir(r.forkDir())
	if err != nil {
		return err
	}
	for _, file := range files {
		if file.IsDir() || !slices.Contains(allowed, file.Name()) {
			return fmt.Errorf("unrecorded file in go-pty fork: %s", file.Name())
		}
	}
	return nil
}

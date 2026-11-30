package main

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
)

type payload struct {
	Source string `json:"source"`
	Name   string `json:"name"`
	SHA256 string `json:"sha256"`
}
type provenance struct {
	File      string `json:"file,omitempty"`
	SourceURL string `json:"source_url"`
	SHA256    string `json:"sha256"`
}
type runtimeManifest struct {
	Version       string               `json:"version"`
	SourceURL     string               `json:"source_url"`
	Archive       string               `json:"archive"`
	SHA256        string               `json:"sha256"`
	License       provenance           `json:"license"`
	Architectures map[string][]payload `json:"architectures"`
}

var versionPattern = regexp.MustCompile(`^\d+(?:\.\d+){2,3}$`)
var checksumPattern = regexp.MustCompile(`^[0-9a-fA-F]{64}$`)

func archiveFile(archive *zip.Reader, name string) ([]byte, error) {
	file, err := archive.Open(name)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	return io.ReadAll(file)
}

func inspectRuntime(data []byte, version string) (map[string][]payload, error) {
	archive, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return nil, err
	}
	var spec []byte
	count := 0
	for _, file := range archive.File {
		if filepath.Ext(file.Name) == ".nuspec" {
			count++
			spec, err = archiveFile(archive, file.Name)
			if err != nil {
				return nil, err
			}
		}
	}
	if count != 1 {
		return nil, errors.New("expected one NuGet manifest")
	}
	var metadata struct {
		ID      string `xml:"metadata>id"`
		Version string `xml:"metadata>version"`
		License string `xml:"metadata>license"`
	}
	if err := xml.Unmarshal(spec, &metadata); err != nil {
		return nil, err
	}
	if metadata.ID != "Microsoft.Windows.Console.ConPTY" || metadata.Version != version || metadata.License != "MIT" {
		return nil, errors.New("NuGet identity, version, or license differs from expected pin")
	}
	entries := make(map[string][]payload)
	for _, arch := range []string{"x64", "arm64", "x86"} {
		for _, file := range []payload{
			{Source: "runtimes/win-" + arch + "/native/conpty.dll", Name: "conpty.dll"},
			{Source: "build/native/runtimes/" + arch + "/OpenConsole.exe", Name: "OpenConsole.exe"},
		} {
			data, err := archiveFile(archive, file.Source)
			if err != nil {
				return nil, err
			}
			file.SHA256 = hash(data)
			entries[arch] = append(entries[arch], file)
		}
	}
	return entries, nil
}

func (r repository) readManifest() (runtimeManifest, error) {
	var manifest runtimeManifest
	err := readJSON(filepath.Join(r.runtimeDir(), "manifest.json"), &manifest)
	return manifest, err
}

func (r repository) validateLayout(manifest runtimeManifest) error {
	if !versionPattern.MatchString(manifest.Version) || manifest.Archive != "assets/conpty-"+manifest.Version+".nupkg" {
		return errors.New("unexpected runtime archive path or version")
	}
	assets, err := os.ReadDir(filepath.Join(r.runtimeDir(), "assets"))
	if err != nil {
		return err
	}
	if len(assets) != 1 || assets[0].IsDir() || assets[0].Name() != filepath.Base(manifest.Archive) {
		return errors.New("runtime assets must contain exactly the pinned archive")
	}
	if manifest.License.File != "LICENSE.microsoft" {
		return errors.New("unexpected runtime license path")
	}
	return checkFile(filepath.Join(r.runtimeDir(), manifest.License.File), manifest.License.SHA256)
}

func (r repository) verifyRuntime() error {
	manifest, err := r.readManifest()
	if err != nil {
		return err
	}
	if err := r.validateLayout(manifest); err != nil {
		return err
	}
	data, err := os.ReadFile(filepath.Join(r.runtimeDir(), filepath.FromSlash(manifest.Archive)))
	if err != nil {
		return err
	}
	if err := checked(data, manifest.SHA256); err != nil {
		return err
	}
	entries, err := inspectRuntime(data, manifest.Version)
	if err != nil {
		return err
	}
	if !reflect.DeepEqual(entries, manifest.Architectures) {
		return errors.New("runtime entry hashes differ from manifest")
	}
	return nil
}

func (r repository) updateRuntime(version, checksum string) error {
	if !versionPattern.MatchString(version) {
		return errors.New("invalid NuGet version")
	}
	if !checksumPattern.MatchString(checksum) {
		return errors.New("supply an independently verified SHA-256")
	}
	url := fmt.Sprintf("https://api.nuget.org/v3-flatcontainer/microsoft.windows.console.conpty/%s/microsoft.windows.console.conpty.%s.nupkg", version, version)
	data, err := r.download(url)
	if err != nil {
		return err
	}
	if err := checked(data, checksum); err != nil {
		return err
	}
	entries, err := inspectRuntime(data, version)
	if err != nil {
		return err
	}
	manifest, err := r.readManifest()
	if err != nil {
		return err
	}
	if err := r.validateLayout(manifest); err != nil {
		return err
	}
	old := filepath.Join(r.runtimeDir(), filepath.FromSlash(manifest.Archive))
	manifest.Version, manifest.SourceURL, manifest.SHA256 = version, url, hash(data)
	manifest.Archive = "assets/conpty-" + version + ".nupkg"
	manifest.Architectures = entries
	metadata, err := jsonBytes(manifest)
	if err != nil {
		return err
	}
	target := filepath.Join(r.runtimeDir(), filepath.FromSlash(manifest.Archive))
	if err := atomicWrite(target, data); err != nil {
		return err
	}
	if err := atomicWrite(filepath.Join(r.runtimeDir(), "manifest.json"), metadata); err != nil {
		return err
	}
	if old != target {
		if err := os.Remove(old); err != nil {
			return err
		}
	}
	return r.verifyRuntime()
}

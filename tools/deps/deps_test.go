package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func writeTestFile(t *testing.T, path string, data []byte) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
}

func runtimeFixture(t *testing.T, version, license string) []byte {
	t.Helper()
	var buffer bytes.Buffer
	archive := zip.NewWriter(&buffer)
	files := map[string]string{
		"runtime.nuspec": `<package xmlns="http://schemas.microsoft.com/packaging/2011/08/nuspec.xsd"><metadata><id>Microsoft.Windows.Console.ConPTY</id><version>` + version + `</version><license>` + license + `</license></metadata></package>`,
	}
	for _, arch := range []string{"x64", "arm64", "x86"} {
		files["runtimes/win-"+arch+"/native/conpty.dll"] = arch + "-dll"
		files["build/native/runtimes/"+arch+"/OpenConsole.exe"] = arch + "-exe"
	}
	for name, data := range files {
		file, err := archive.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := file.Write([]byte(data)); err != nil {
			t.Fatal(err)
		}
	}
	if err := archive.Close(); err != nil {
		t.Fatal(err)
	}
	return buffer.Bytes()
}

func fixtureRepository(t *testing.T) repository {
	t.Helper()
	r := repository{root: t.TempDir()}
	data := runtimeFixture(t, "1.2.3", "MIT")
	entries, err := inspectRuntime(data, "1.2.3")
	if err != nil {
		t.Fatal(err)
	}
	manifest := runtimeManifest{Version: "1.2.3", Archive: "assets/conpty-1.2.3.nupkg",
		SHA256: hash(data), Architectures: entries, License: provenance{File: "LICENSE.microsoft", SHA256: hash([]byte("license"))}}
	metadata, err := jsonBytes(manifest)
	if err != nil {
		t.Fatal(err)
	}
	writeTestFile(t, filepath.Join(r.runtimeDir(), "manifest.json"), metadata)
	writeTestFile(t, filepath.Join(r.runtimeDir(), manifest.Archive), data)
	writeTestFile(t, filepath.Join(r.runtimeDir(), "LICENSE.microsoft"), []byte("license"))
	return r
}

type transportFunc func(*http.Request) (*http.Response, error)

func (f transportFunc) RoundTrip(request *http.Request) (*http.Response, error) { return f(request) }

func mockDownload(t *testing.T, data []byte) *http.Client {
	t.Helper()
	return &http.Client{Transport: transportFunc(func(request *http.Request) (*http.Response, error) {
		if request.URL.Host != "api.nuget.org" {
			t.Errorf("unexpected download URL: %s", request.URL)
		}
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(bytes.NewReader(data)), Header: make(http.Header)}, nil
	})}
}

func TestChecksumRejectsModifiedDownload(t *testing.T) {
	if err := checked([]byte("modified"), hash([]byte("original"))); err == nil {
		t.Fatal("accepted modified data")
	}
}

func TestRuntimeRejectsCorruptPayloadHash(t *testing.T) {
	r := fixtureRepository(t)
	if err := r.verifyRuntime(); err != nil {
		t.Fatal(err)
	}
	manifest, err := r.readManifest()
	if err != nil {
		t.Fatal(err)
	}
	manifest.Architectures["arm64"][0].SHA256 = strings.Repeat("0", 64)
	data, err := jsonBytes(manifest)
	if err != nil {
		t.Fatal(err)
	}
	writeTestFile(t, filepath.Join(r.runtimeDir(), "manifest.json"), data)
	if err := r.verifyRuntime(); err == nil || !strings.Contains(err.Error(), "entry hashes") {
		t.Fatalf("unexpected result: %v", err)
	}
}

func TestRuntimeUpdateValidatesBeforeWriting(t *testing.T) {
	for _, scenario := range []string{"checksum", "license", "version"} {
		t.Run(scenario, func(t *testing.T) {
			r := fixtureRepository(t)
			before, err := os.ReadFile(filepath.Join(r.runtimeDir(), "manifest.json"))
			if err != nil {
				t.Fatal(err)
			}
			data := runtimeFixture(t, "2.3.4", "MIT")
			if scenario == "license" {
				data = runtimeFixture(t, "2.3.4", "unknown")
			}
			if scenario == "version" {
				data = runtimeFixture(t, "9.9.9", "MIT")
			}
			checksum := hash(data)
			if scenario == "checksum" {
				checksum = strings.Repeat("0", 64)
			}
			r.client = mockDownload(t, data)
			if err := r.updateRuntime("2.3.4", checksum); err == nil {
				t.Fatal("accepted invalid download")
			}
			after, err := os.ReadFile(filepath.Join(r.runtimeDir(), "manifest.json"))
			if err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(before, after) {
				t.Fatal("manifest changed after failed validation")
			}
			if err := r.verifyRuntime(); err != nil {
				t.Fatal("old runtime changed:", err)
			}
		})
	}
}

func TestRuntimeUpdateReplacesKnownAsset(t *testing.T) {
	r := fixtureRepository(t)
	data := runtimeFixture(t, "2.3.4", "MIT")
	r.client = mockDownload(t, data)
	if err := r.updateRuntime("2.3.4", hash(data)); err != nil {
		t.Fatal(err)
	}
	manifest, err := r.readManifest()
	if err != nil {
		t.Fatal(err)
	}
	if manifest.Version != "2.3.4" {
		t.Fatalf("wrong version: %s", manifest.Version)
	}
	if _, err := os.Stat(filepath.Join(r.runtimeDir(), "assets", "conpty-1.2.3.nupkg")); !os.IsNotExist(err) {
		t.Fatalf("old asset was not removed: %v", err)
	}
	// Reinstalling the same version must also replace files on Windows.
	if err := r.updateRuntime("2.3.4", hash(data)); err != nil {
		t.Fatal(err)
	}
}

func TestDefaultBuildDoesNotEmbedRuntime(t *testing.T) {
	root, err := findRoot(".")
	if err != nil {
		t.Fatal(err)
	}
	for _, bundled := range []bool{false, true} {
		args := []string{"list", "-json"}
		if bundled {
			args = append(args, "-tags", "bundled_conpty")
		}
		cmd := exec.Command("go", append(args, "./internal/conptyruntime")...)
		cmd.Dir = root
		cmd.Env = append(os.Environ(), "GOOS=windows", "GOARCH=amd64")
		data, err := cmd.Output()
		if err != nil {
			t.Fatal(err)
		}
		var info struct{ GoFiles, EmbedFiles []string }
		if err := json.Unmarshal(data, &info); err != nil {
			t.Fatal(err)
		}
		if !bundled && len(info.EmbedFiles) != 0 {
			t.Fatal("default build embeds runtime assets")
		}
		if bundled {
			archives := 0
			manifest := false
			for _, file := range info.EmbedFiles {
				if strings.HasSuffix(file, ".nupkg") {
					archives++
				}
				if file == "manifest.json" {
					manifest = true
				}
			}
			if archives != 1 || !manifest {
				t.Fatalf("incomplete bundled assets: %v", info.EmbedFiles)
			}
		}
	}
}

func TestVerifierDetectsUnrecordedForkChange(t *testing.T) {
	root, err := findRoot(".")
	if err != nil {
		t.Fatal(err)
	}
	r := repository{root: t.TempDir()}
	for _, path := range []string{"go.mod", "go.sum", "apps/desktop/go.mod"} {
		data, err := os.ReadFile(filepath.Join(root, path))
		if err != nil {
			t.Fatal(err)
		}
		writeTestFile(t, r.path(path), data)
	}
	files, err := os.ReadDir(filepath.Join(root, "third_party", "go-pty"))
	if err != nil {
		t.Fatal(err)
	}
	for _, file := range files {
		data, err := os.ReadFile(filepath.Join(root, "third_party", "go-pty", file.Name()))
		if err != nil {
			t.Fatal(err)
		}
		if file.Name() == "pty.go" {
			data = append(data, []byte("\n// unrecorded change\n")...)
		}
		writeTestFile(t, filepath.Join(r.forkDir(), file.Name()), data)
	}
	if err := r.verifyUpstream(); err == nil || !strings.Contains(err.Error(), "unrecorded local change") {
		t.Fatalf("unexpected result: %v", err)
	}
}

func TestNoticesRejectNonemptyOutput(t *testing.T) {
	r := repository{root: t.TempDir()}
	output := t.TempDir()
	path := filepath.Join(output, "keep.txt")
	writeTestFile(t, path, []byte("keep"))
	if err := r.notices(output, false, false); err == nil {
		t.Fatal("accepted nonempty output")
	}
	data, err := os.ReadFile(path)
	if err != nil || string(data) != "keep" {
		t.Fatal("existing output was modified")
	}
}

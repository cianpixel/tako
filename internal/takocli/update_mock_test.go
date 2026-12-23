package takocli

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/cianpixel/tako/internal/config"
)

// Supply a verified archive through local tool shims. This exercises the real
// bundled installer, binary replacement and restart without a network download.
func mockServerUpdate(t *testing.T, home, binary string) {
	t.Helper()
	data, err := os.ReadFile(binary)
	if err != nil {
		t.Fatal(err)
	}
	var compressed bytes.Buffer
	gz := gzip.NewWriter(&compressed)
	tarball := tar.NewWriter(gz)
	if err := tarball.WriteHeader(&tar.Header{Name: "tako", Mode: 0755, Size: int64(len(data))}); err != nil {
		t.Fatal(err)
	}
	if _, err := tarball.Write(data); err != nil {
		t.Fatal(err)
	}
	if err := tarball.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	archive := filepath.Join(home, "release.tar.gz")
	if err := os.WriteFile(archive, compressed.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	toolDir := filepath.Join(home, "mock-tools")
	if err := os.MkdirAll(toolDir, 0700); err != nil {
		t.Fatal(err)
	}
	tool := func(name, script string) {
		if err := os.WriteFile(filepath.Join(toolDir, name), []byte("#!/bin/sh\nset -eu\n"+script), 0700); err != nil {
			t.Fatal(err)
		}
	}
	tool("systemctl", "exit 1\n")
	tool("curl", `out=''
while [ "$#" -gt 0 ]; do
  if [ "$1" = -o ]; then out=$2; shift 2; else shift; fi
done
case "$out" in
  */release.json) printf '{}' > "$out" ;;
  *) cp "$TAKO_TEST_UPDATE_ARCHIVE" "$out" ;;
esac
`)
	tool("jq", fmt.Sprintf(`case "$*" in
  *tag_name*) printf 'v%s\n' ;;
  *browser_download_url*) printf 'https://github.com/cianpixel/tako/releases/download/v%s/Tako-%s-linux-amd64-server.tar.gz\n' ;;
  *digest*) printf 'sha256:%x\n' ;;
  *size*) printf '%d\n' ;;
  *) exit 1 ;;
esac
`, config.AppVersion, config.AppVersion, config.AppVersion, sha256.Sum256(compressed.Bytes()), compressed.Len()))
	t.Setenv("TAKO_TEST_UPDATE_ARCHIVE", archive)
	t.Setenv("PATH", toolDir+string(os.PathListSeparator)+os.Getenv("PATH"))
}

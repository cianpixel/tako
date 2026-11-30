// Command deps verifies pinned sources, updates ConPTY, and collects release notices.
// It uses only the Go standard library.
package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

type repository struct {
	root   string
	client *http.Client
}

func findRoot(start string) (string, error) {
	dir, err := filepath.Abs(start)
	if err != nil {
		return "", err
	}
	for {
		if _, err := os.Stat(filepath.Join(dir, "third_party", "go-pty", "upstream.json")); err == nil {
			return dir, nil
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return "", errors.New("run inside the Tako repository")
		}
		dir = parent
	}
}

func (r repository) path(parts ...string) string {
	return filepath.Join(append([]string{r.root}, parts...)...)
}
func (r repository) runtimeDir() string { return r.path("internal", "conptyruntime") }
func (r repository) forkDir() string    { return r.path("third_party", "go-pty") }

func command(dir, name string, args ...string) ([]byte, error) {
	if runtime.GOOS == "windows" && name == "pnpm" {
		// pnpm is a Windows .cmd shim. All arguments here are fixed by the collector.
		args = append([]string{"/d", "/c", "pnpm"}, args...)
		name = "cmd.exe"
	}
	cmd := exec.Command(name, args...)
	cmd.Dir = dir
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	data, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("%s: %w\n%s", name, err, stderr.String())
	}
	return data, nil
}

func hash(data []byte) string { return fmt.Sprintf("%x", sha256.Sum256(data)) }
func checked(data []byte, checksum string) error {
	if !strings.EqualFold(hash(data), checksum) {
		return errors.New("SHA-256 mismatch")
	}
	return nil
}
func checkFile(path, checksum string) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if err := checked(data, checksum); err != nil {
		return fmt.Errorf("%s: %w", path, err)
	}
	return nil
}
func canonical(data []byte) []byte { return bytes.ReplaceAll(data, []byte("\r\n"), []byte("\n")) }
func readJSON(path string, value any) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(data, value); err != nil {
		return fmt.Errorf("%s: %w", path, err)
	}
	return nil
}
func jsonBytes(value any) ([]byte, error) {
	data, err := json.MarshalIndent(value, "", "  ")
	return append(data, '\n'), err
}

func atomicWrite(path string, data []byte) error {
	file, err := os.CreateTemp(filepath.Dir(path), ".deps-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	_, writeErr := file.Write(data)
	closeErr := file.Close()
	if err := errors.Join(writeErr, closeErr); err != nil {
		return err
	}
	return os.Rename(file.Name(), path)
}

func safeName(name string) bool {
	return name != "" && name != "." && name != ".." && !strings.ContainsAny(name, `/\:`)
}

func (r repository) download(url string) ([]byte, error) {
	response, err := r.client.Get(url)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("download %s: %s", url, response.Status)
	}
	return io.ReadAll(response.Body)
}

func execute(args []string) error {
	if len(args) == 0 {
		return errors.New("usage: go run ./tools/deps <verify|runtime-update|notices> [options]")
	}
	root, err := findRoot(".")
	if err != nil {
		return err
	}
	r := repository{root: root, client: &http.Client{Timeout: 60 * time.Second}}
	flags := flag.NewFlagSet(args[0], flag.ContinueOnError)
	switch args[0] {
	case "verify":
		if err := flags.Parse(args[1:]); err != nil {
			return err
		}
		if flags.NArg() != 0 {
			return errors.New("verify takes no arguments")
		}
		if err := r.verifyRuntime(); err != nil {
			return err
		}
		fmt.Println("ConPTY archive, all architectures, and license verified")
		if err := r.verifyUpstream(); err != nil {
			return err
		}
		fmt.Println("go-pty: pinned upstream + checked-in patch matches local fork")
	case "runtime-update":
		version := flags.String("version", "", "NuGet version")
		checksum := flags.String("sha256", "", "independently verified archive SHA-256")
		if err := flags.Parse(args[1:]); err != nil {
			return err
		}
		if flags.NArg() != 0 {
			return errors.New("unexpected runtime-update arguments")
		}
		if err := r.updateRuntime(*version, *checksum); err != nil {
			return err
		}
		fmt.Println("Runtime updated and verified. Review changes and test both Windows runtime modes.")
	case "notices":
		output := flags.String("output", "", "new or empty output directory")
		bundled := flags.Bool("bundled", false, "include Microsoft ConPTY notices")
		desktop := flags.Bool("desktop", false, "include Windows desktop dependencies")
		if err := flags.Parse(args[1:]); err != nil {
			return err
		}
		if *output == "" || flags.NArg() != 0 {
			return errors.New("notices requires --output <directory>")
		}
		return r.notices(*output, *bundled, *desktop)
	default:
		return fmt.Errorf("unknown command %q", args[0])
	}
	return nil
}

func main() {
	if err := execute(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "deps:", err)
		os.Exit(1)
	}
}

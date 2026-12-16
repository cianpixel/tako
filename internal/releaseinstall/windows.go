//go:build windows

package releaseinstall

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"

	"golang.org/x/sys/windows"
)

// UpdateWindows verifies the distribution installer and opens it with UAC.
func UpdateWindows() error {
	client := &http.Client{Timeout: 10 * time.Minute, CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if req.URL.Scheme != "https" || len(via) >= 10 {
			return fmt.Errorf("invalid download redirect")
		}
		return nil
	}}
	req, _ := http.NewRequest("GET", "https://api.github.com/repos/cianpixel/tako/releases/latest", nil)
	req.Header.Set("User-Agent", "Tako-update")
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("release request returned HTTP %d", resp.StatusCode)
	}
	var release struct {
		Tag        string `json:"tag_name"`
		Draft      bool   `json:"draft"`
		Prerelease bool   `json:"prerelease"`
		Assets     []struct {
			Name   string `json:"name"`
			URL    string `json:"browser_download_url"`
			Digest string `json:"digest"`
			Size   int64  `json:"size"`
		} `json:"assets"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&release); err != nil {
		return err
	}
	if release.Draft || release.Prerelease || !regexp.MustCompile(`^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$`).MatchString(release.Tag) {
		return fmt.Errorf("invalid stable release")
	}
	name := fmt.Sprintf("Tako-%s-%s-setup.exe", strings.TrimPrefix(release.Tag, "v"), runtime.GOARCH)
	for _, asset := range release.Assets {
		if asset.Name != name {
			continue
		}
		u, err := url.Parse(asset.URL)
		digest, digestErr := hex.DecodeString(strings.TrimPrefix(asset.Digest, "sha256:"))
		if err != nil || u.Scheme != "https" || u.Host != "github.com" || u.Path != "/cianpixel/tako/releases/download/"+release.Tag+"/"+name || u.RawQuery != "" || !strings.HasPrefix(asset.Digest, "sha256:") || digestErr != nil || len(digest) != sha256.Size || asset.Size <= 0 || asset.Size > 1<<30 {
			return fmt.Errorf("invalid release asset")
		}
		response, err := client.Get(asset.URL)
		if err != nil {
			return err
		}
		defer response.Body.Close()
		if response.StatusCode != 200 {
			return fmt.Errorf("download returned HTTP %d", response.StatusCode)
		}
		dir, err := os.MkdirTemp("", "tako-update-")
		if err != nil {
			return err
		}
		keepInstaller := false
		defer func() {
			if !keepInstaller {
				_ = os.RemoveAll(dir)
			}
		}()
		path := filepath.Join(dir, name)
		file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			return err
		}
		hash := sha256.New()
		var downloaded int64
		buf := make([]byte, 128*1024)
		for {
			n, readErr := response.Body.Read(buf)
			if n > 0 {
				downloaded += int64(n)
				if downloaded > asset.Size {
					file.Close()
					return fmt.Errorf("download size mismatch")
				}
				if _, err := io.MultiWriter(file, hash).Write(buf[:n]); err != nil {
					file.Close()
					return err
				}
				fmt.Printf("\rDownloading: %d%% (%d / %d bytes)", downloaded*100/asset.Size, downloaded, asset.Size)
			}
			if readErr == io.EOF {
				break
			}
			if readErr != nil {
				file.Close()
				return readErr
			}
		}
		fmt.Println()
		if err := file.Close(); err != nil {
			return err
		}
		if downloaded != asset.Size || !strings.EqualFold(hex.EncodeToString(hash.Sum(nil)), hex.EncodeToString(digest)) {
			return fmt.Errorf("download verification failed")
		}
		filePath, err := windows.UTF16PtrFromString(path)
		if err != nil {
			return err
		}
		verb, _ := windows.UTF16PtrFromString("runas")
		if err := windows.ShellExecute(0, verb, filePath, nil, nil, windows.SW_SHOWNORMAL); err != nil {
			return err
		}
		keepInstaller = true
		fmt.Println("Installer opened. Complete the update in the installer.")
		return nil
	}
	return fmt.Errorf("no installer for %s", runtime.GOARCH)
}

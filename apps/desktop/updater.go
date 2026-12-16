package main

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
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/cianpixel/tako/internal/config"
)

type desktopUpdateStatus struct {
	State      string `json:"state"`
	Version    string `json:"version,omitempty"`
	Percent    int    `json:"percent,omitempty"`
	Downloaded int64  `json:"downloaded"`
	Total      int64  `json:"total"`
	Error      string `json:"error,omitempty"`
}

type desktopUpdater struct {
	mu     sync.Mutex
	status desktopUpdateStatus
	path   string
	digest string
}

var desktopUpdate desktopUpdater
var updateClient = &http.Client{Timeout: 10 * time.Minute}

func newerVersion(candidate, current string) bool {
	parse := func(value string) ([3]uint64, bool) {
		var result [3]uint64
		parts := strings.Split(value, ".")
		if len(parts) != len(result) {
			return result, false
		}
		for i, part := range parts {
			if part == "" || (len(part) > 1 && part[0] == '0') {
				return result, false
			}
			for _, digit := range part {
				if digit < '0' || digit > '9' {
					return result, false
				}
			}
			n, err := strconv.ParseUint(part, 10, 64)
			if err != nil {
				return result, false
			}
			result[i] = n
		}
		return result, true
	}
	a, ok := parse(candidate)
	if !ok {
		return false
	}
	b, ok := parse(current)
	if !ok {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return a[i] > b[i]
		}
	}
	return false
}

func (u *desktopUpdater) getStatus() desktopUpdateStatus {
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.status.State == "" {
		return desktopUpdateStatus{State: "idle"}
	}
	return u.status
}

func (u *desktopUpdater) download(version string) error {
	if !newerVersion(version, config.AppVersion) {
		return fmt.Errorf("invalid update version")
	}
	u.mu.Lock()
	if u.status.State == "downloading" {
		u.mu.Unlock()
		return fmt.Errorf("download already in progress")
	}
	u.status = desktopUpdateStatus{State: "downloading", Version: version}
	u.path, u.digest = "", ""
	u.mu.Unlock()
	go func() {
		path, digest, err := u.downloadRelease(version)
		u.mu.Lock()
		defer u.mu.Unlock()
		if err != nil {
			u.status = desktopUpdateStatus{State: "error", Version: version, Error: err.Error()}
			return
		}
		u.path, u.digest = path, digest
		u.status.State = "downloaded"
		u.status.Percent = 100
	}()
	return nil
}

func (u *desktopUpdater) downloadRelease(version string) (string, string, error) {
	if runtime.GOOS != "windows" && (runtime.GOOS != "linux" || runtime.GOARCH != "amd64") {
		return "", "", fmt.Errorf("automatic download is available on Windows and Linux amd64")
	}
	req, err := http.NewRequest(http.MethodGet, "https://api.github.com/repos/cianpixel/tako/releases/latest", nil)
	if err != nil {
		return "", "", err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "Tako-update")
	resp, err := updateClient.Do(req)
	if err != nil {
		return "", "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", "", fmt.Errorf("GitHub returned HTTP %d", resp.StatusCode)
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
		return "", "", err
	}
	if release.Draft || release.Prerelease || strings.TrimPrefix(release.Tag, "v") != version {
		return "", "", fmt.Errorf("release changed; check for updates again")
	}
	name := fmt.Sprintf("Tako-%s-%s-setup.exe", version, runtime.GOARCH)
	if runtime.GOOS == "linux" {
		name = fmt.Sprintf("Tako-%s-linux-amd64.deb", version)
	}
	var targetURL, digest string
	var size int64
	for _, asset := range release.Assets {
		if asset.Name == name {
			targetURL, digest, size = asset.URL, strings.TrimPrefix(asset.Digest, "sha256:"), asset.Size
			break
		}
	}
	parsed, err := url.Parse(targetURL)
	hashBytes, hashErr := hex.DecodeString(digest)
	if err != nil || parsed.Scheme != "https" || parsed.Host != "github.com" || !strings.HasPrefix(parsed.Path, "/cianpixel/tako/releases/download/") || len(hashBytes) != sha256.Size || hashErr != nil || size <= 0 || size > 1<<30 {
		return "", "", fmt.Errorf("no verifiable installer for this release")
	}
	u.mu.Lock()
	u.status.Total = size
	u.mu.Unlock()
	req, _ = http.NewRequest(http.MethodGet, targetURL, nil)
	req.Header.Set("User-Agent", "Tako-update")
	resp2, err := updateClient.Do(req)
	if err != nil {
		return "", "", err
	}
	defer resp2.Body.Close()
	if resp2.StatusCode != http.StatusOK {
		return "", "", fmt.Errorf("download returned HTTP %d", resp2.StatusCode)
	}
	dir, err := os.MkdirTemp("", "tako-update-")
	if err != nil {
		return "", "", err
	}
	path := filepath.Join(dir, name)
	file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		_ = os.RemoveAll(dir)
		return "", "", err
	}
	defer func() {
		_ = file.Close()
		if err != nil {
			_ = os.RemoveAll(dir)
		}
	}()
	hash := sha256.New()
	buf := make([]byte, 128*1024)
	var written int64
	for {
		n, readErr := resp2.Body.Read(buf)
		if n > 0 {
			written += int64(n)
			if written > size {
				err = fmt.Errorf("installer size mismatch")
				return "", "", err
			}
			if _, err = io.MultiWriter(file, hash).Write(buf[:n]); err != nil {
				return "", "", err
			}
			u.mu.Lock()
			u.status.Percent = int(written * 100 / size)
			u.status.Downloaded = written
			u.mu.Unlock()
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			err = readErr
			return "", "", err
		}
	}
	if written != size || !strings.EqualFold(hex.EncodeToString(hash.Sum(nil)), digest) {
		err = fmt.Errorf("installer verification failed")
		return "", "", err
	}
	if err = file.Close(); err != nil {
		return "", "", err
	}
	return path, strings.ToLower(digest), nil
}

func (u *desktopUpdater) install() error {
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.status.State != "downloaded" || u.path == "" {
		return fmt.Errorf("no verified update is ready")
	}
	file, err := os.Open(u.path)
	if err != nil {
		return err
	}
	h := sha256.New()
	_, err = io.Copy(h, file)
	_ = file.Close()
	if err != nil || hex.EncodeToString(h.Sum(nil)) != u.digest {
		return fmt.Errorf("installer verification failed")
	}
	if err := launchInstaller(u.path); err != nil {
		return err
	}
	u.status.State = "installing"
	return nil
}

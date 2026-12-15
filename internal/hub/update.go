package hub

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/cianpixel/tako/internal/config"
)

const latestHubRelease = "https://api.github.com/repos/cianpixel/tako/releases/latest"

var hubUpdateClient = &http.Client{
	Timeout: 2 * time.Minute,
	CheckRedirect: func(req *http.Request, via []*http.Request) error {
		host := req.URL.Hostname()
		if len(via) >= 10 || req.URL.Scheme != "https" || !(host == "github.com" || strings.HasSuffix(host, ".github.com") || strings.HasSuffix(host, ".githubusercontent.com")) {
			return errors.New("untrusted update redirect")
		}
		return nil
	},
}

type hubRelease struct {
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
type hubUpdateInfo struct {
	CurrentVersion string `json:"current_version"`
	LatestVersion  string `json:"latest_version"`
	Available      bool   `json:"available"`
	CanApply       bool   `json:"can_apply"`
	Reason         string `json:"reason,omitempty"`
	ReleaseURL     string `json:"release_url"`
	Size           int64  `json:"size,omitempty"`
}

type hubUpdateProgress struct {
	Phase      string `json:"phase"`
	Downloaded int64  `json:"downloaded"`
	Total      int64  `json:"total"`
}

func (s *Server) setUpdateProgress(progress hubUpdateProgress) {
	s.updateProgressMu.Lock()
	s.updateProgress = progress
	s.updateProgressMu.Unlock()
}

func (s *Server) handleUpdateProgress(w http.ResponseWriter, r *http.Request) {
	if !s.adminUpdate(w, r) {
		return
	}
	s.updateProgressMu.RLock()
	progress := s.updateProgress
	s.updateProgressMu.RUnlock()
	if progress.Phase == "" {
		progress.Phase = "idle"
	}
	w.Header().Set("Cache-Control", "no-store")
	writeHubJSON(w, 200, progress)
}

func hubVersion(v string) ([3]uint64, error) {
	var out [3]uint64
	p := strings.Split(strings.TrimPrefix(v, "v"), ".")
	if len(p) != 3 {
		return out, errors.New("invalid version")
	}
	for i, x := range p {
		if x == "" || (len(x) > 1 && x[0] == '0') {
			return out, errors.New("invalid version")
		}
		for _, c := range x {
			if c < '0' || c > '9' {
				return out, errors.New("invalid version")
			}
		}
		n, err := strconv.ParseUint(x, 10, 64)
		if err != nil {
			return out, err
		}
		out[i] = n
	}
	return out, nil
}
func fetchHubRelease(ctx context.Context, client *http.Client, endpoint, current string) (hubRelease, hubUpdateInfo, error) {
	var release hubRelease
	info := hubUpdateInfo{CurrentVersion: current, ReleaseURL: "https://github.com/cianpixel/tako/releases/latest"}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return release, info, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "Tako-Hub-update")
	resp, err := client.Do(req)
	if err != nil {
		return release, info, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return release, info, fmt.Errorf("GitHub returned HTTP %d", resp.StatusCode)
	}
	if err = json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&release); err != nil {
		return release, info, err
	}
	if release.Draft || release.Prerelease {
		return release, info, errors.New("release is not stable")
	}
	latest, err := hubVersion(release.Tag)
	if err != nil {
		return release, info, err
	}
	installed, err := hubVersion(current)
	if err != nil {
		return release, info, err
	}
	info.LatestVersion = strings.TrimPrefix(release.Tag, "v")
	for i := range latest {
		if latest[i] != installed[i] {
			info.Available = latest[i] > installed[i]
			break
		}
	}
	return release, info, nil
}
func hubAsset(release hubRelease) (string, string, int64, error) {
	name := fmt.Sprintf("Tako-%s-linux-amd64-hub", strings.TrimPrefix(release.Tag, "v"))
	for _, a := range release.Assets {
		if a.Name != name {
			continue
		}
		u, err := url.Parse(a.URL)
		hash, hashErr := hex.DecodeString(strings.TrimPrefix(a.Digest, "sha256:"))
		expectedPath := "/cianpixel/tako/releases/download/" + release.Tag + "/" + name
		if err != nil || u.Scheme != "https" || u.Host != "github.com" || u.Path != expectedPath || u.RawQuery != "" || !strings.HasPrefix(a.Digest, "sha256:") || hashErr != nil || len(hash) != sha256.Size || a.Size <= 0 || a.Size > 256<<20 {
			return "", "", 0, errors.New("release asset is not verifiable")
		}
		return a.URL, strings.TrimPrefix(a.Digest, "sha256:"), a.Size, nil
	}
	return "", "", 0, errors.New("this release has no Linux Hub binary")
}
func (s *Server) adminUpdate(w http.ResponseWriter, r *http.Request) bool {
	user, _, ok := s.currentUser(r)
	if !ok {
		writeHubErr(w, 401, "UNAUTHORIZED", "Hub login required")
		return false
	}
	if !s.Store.IsAdmin(user.ID) {
		writeHubErr(w, 403, "ADMIN_REQUIRED", "Hub administrator required")
		return false
	}
	return true
}
func (s *Server) updateCapability(release hubRelease) (bool, string) {
	if runtime.GOOS != "linux" || runtime.GOARCH != "amd64" {
		return false, "Automatic installation requires Linux amd64."
	}
	if os.Getenv("INVOCATION_ID") == "" || s.Cfg.RestartForUpdate == nil {
		return false, "Automatic installation requires a systemd-managed Hub."
	}
	if _, _, _, err := hubAsset(release); err != nil {
		return false, err.Error()
	}
	return true, ""
}
func (s *Server) handleCheckUpdate(w http.ResponseWriter, r *http.Request) {
	if !s.adminUpdate(w, r) {
		return
	}
	release, info, err := fetchHubRelease(r.Context(), hubUpdateClient, latestHubRelease, config.AppVersion)
	if err != nil {
		writeHubErr(w, 502, "UPDATE_CHECK_FAILED", "Could not check GitHub releases")
		return
	}
	info.CanApply, info.Reason = s.updateCapability(release)
	if _, _, size, err := hubAsset(release); err == nil {
		info.Size = size
	}
	writeHubJSON(w, 200, info)
}
func (s *Server) handleApplyUpdate(w http.ResponseWriter, r *http.Request) {
	if !s.adminUpdate(w, r) {
		return
	}
	// JSON cannot be submitted by a cross-site HTML form; reject origins other than this Hub.
	origin := r.Header.Get("Origin")
	if !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
		writeHubErr(w, 415, "INVALID_REQUEST", "JSON required")
		return
	}
	if origin != "" {
		parsed, err := url.Parse(origin)
		if err != nil || parsed.Host != r.Host || (parsed.Scheme != "https" && parsed.Scheme != "http") {
			writeHubErr(w, 403, "INVALID_ORIGIN", "Invalid request origin")
			return
		}
	}
	var input struct {
		Version string `json:"version"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&input) != nil {
		writeHubErr(w, 400, "INVALID_REQUEST", "Version required")
		return
	}
	if !s.updateMu.TryLock() {
		writeHubErr(w, 409, "UPDATE_IN_PROGRESS", "An update is already running")
		return
	}
	defer s.updateMu.Unlock()
	release, info, err := fetchHubRelease(r.Context(), hubUpdateClient, latestHubRelease, config.AppVersion)
	if err != nil {
		writeHubErr(w, 502, "UPDATE_CHECK_FAILED", "Could not check GitHub releases")
		return
	}
	capable, reason := s.updateCapability(release)
	if !info.Available || !capable || input.Version != info.LatestVersion {
		writeHubErr(w, 409, "UPDATE_UNAVAILABLE", reasonOr(reason, "The selected update is no longer available"))
		return
	}
	_, _, total, _ := hubAsset(release)
	s.setUpdateProgress(hubUpdateProgress{Phase: "downloading", Total: total})
	if err = s.installHubRelease(r.Context(), release, info.LatestVersion, func(phase string, downloaded, total int64) {
		s.setUpdateProgress(hubUpdateProgress{Phase: phase, Downloaded: downloaded, Total: total})
	}); err != nil {
		s.setUpdateProgress(hubUpdateProgress{Phase: "failed"})
		writeHubErr(w, 500, "UPDATE_FAILED", err.Error())
		return
	}
	s.setUpdateProgress(hubUpdateProgress{Phase: "restarting", Downloaded: total, Total: total})
	writeHubJSON(w, 200, map[string]any{"restarting": true, "version": info.LatestVersion})
	if flusher, ok := w.(http.Flusher); ok {
		flusher.Flush()
	}
	go func() { time.Sleep(time.Second); s.Cfg.RestartForUpdate() }()
}
func reasonOr(reason, fallback string) string {
	if reason != "" {
		return reason
	}
	return fallback
}
func (s *Server) installHubRelease(ctx context.Context, release hubRelease, version string, progress func(string, int64, int64)) error {
	executable, err := os.Executable()
	if err != nil {
		return err
	}
	return installHubAssetWithProgress(ctx, release, version, executable, hubUpdateClient, progress)
}

func installHubAsset(ctx context.Context, release hubRelease, version, executable string, client *http.Client) error {
	return installHubAssetWithProgress(ctx, release, version, executable, client, nil)
}

type updateProgressWriter struct {
	downloaded, total int64
	report            func(string, int64, int64)
}

func (w *updateProgressWriter) Write(p []byte) (int, error) {
	w.downloaded += int64(len(p))
	if w.report != nil {
		w.report("downloading", w.downloaded, w.total)
	}
	return len(p), nil
}

func installHubAssetWithProgress(ctx context.Context, release hubRelease, version, executable string, client *http.Client, progress func(string, int64, int64)) error {
	assetURL, digest, size, err := hubAsset(release)
	if err != nil {
		return err
	}
	executable, err = filepath.EvalSymlinks(executable)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(executable), ".tako-hub-update-*")
	if err != nil {
		return fmt.Errorf("cannot write Hub installation directory: %w", err)
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, assetURL, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "Tako-Hub-update")
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("download returned HTTP %d", resp.StatusCode)
	}
	hash := sha256.New()
	counter := &updateProgressWriter{total: size, report: progress}
	n, err := io.Copy(io.MultiWriter(tmp, hash, counter), io.LimitReader(resp.Body, size+1))
	if err != nil || n != size || !strings.EqualFold(hex.EncodeToString(hash.Sum(nil)), digest) {
		return errors.New("download integrity check failed")
	}
	if progress != nil {
		progress("verifying", n, size)
	}
	if err = tmp.Chmod(0755); err != nil {
		return err
	}
	if err = tmp.Sync(); err != nil {
		return err
	}
	if err = tmp.Close(); err != nil {
		return err
	}
	verifyCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	output, err := exec.CommandContext(verifyCtx, tmp.Name(), "--version").Output()
	if err != nil || strings.TrimSpace(string(output)) != version {
		return errors.New("downloaded Hub version could not be verified")
	}
	if err = os.Rename(tmp.Name(), executable); err != nil {
		return fmt.Errorf("could not replace Hub binary: %w", err)
	}
	return nil
}

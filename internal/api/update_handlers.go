package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/cianpixel/tako/internal/config"
	"github.com/cianpixel/tako/internal/releaseinstall"
)

const githubLatestRelease = "https://api.github.com/repos/cianpixel/tako/releases/latest"
const githubReleasesPage = "https://github.com/cianpixel/tako/releases/latest"

var updateHTTPClient = &http.Client{Timeout: 8 * time.Second}
var webUpdateRunning atomic.Bool
var updateDownloadLine = regexp.MustCompile(`Downloading: ([0-9]+)% \(([0-9]+) / ([0-9]+) bytes\)`)

type updateInfo struct {
	CurrentVersion string `json:"current_version"`
	LatestVersion  string `json:"latest_version,omitempty"`
	Available      bool   `json:"available"`
	ReleaseURL     string `json:"release_url,omitempty"`
	CanApply       bool   `json:"can_apply"`
	ApplyReason    string `json:"apply_reason,omitempty"`
}

func releaseVersion(value string) ([3]uint64, error) {
	var version [3]uint64
	parts := strings.Split(strings.TrimPrefix(value, "v"), ".")
	if len(parts) != len(version) {
		return version, fmt.Errorf("invalid release version")
	}
	for i, part := range parts {
		if part == "" || (len(part) > 1 && part[0] == '0') {
			return version, fmt.Errorf("invalid release version")
		}
		for _, digit := range part {
			if digit < '0' || digit > '9' {
				return version, fmt.Errorf("invalid release version")
			}
		}
		n, err := strconv.ParseUint(part, 10, 64)
		if err != nil {
			return version, err
		}
		version[i] = n
	}
	return version, nil
}

func checkLatestRelease(ctx context.Context, client *http.Client, endpoint, current string) (updateInfo, error) {
	result := updateInfo{CurrentVersion: current}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return result, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "Tako-update-check")
	resp, err := client.Do(req)
	if err != nil {
		return result, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return result, nil
	}
	if resp.StatusCode != http.StatusOK {
		return result, fmt.Errorf("GitHub returned HTTP %d", resp.StatusCode)
	}
	var release struct {
		TagName    string `json:"tag_name"`
		Draft      bool   `json:"draft"`
		Prerelease bool   `json:"prerelease"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&release); err != nil {
		return result, err
	}
	if release.Draft || release.Prerelease {
		return result, fmt.Errorf("GitHub returned a non-stable release")
	}
	latest, err := releaseVersion(release.TagName)
	if err != nil {
		return result, err
	}
	installed, err := releaseVersion(current)
	if err != nil {
		return result, err
	}
	result.LatestVersion = strings.TrimPrefix(release.TagName, "v")
	result.ReleaseURL = githubReleasesPage
	for i := range latest {
		if latest[i] != installed[i] {
			result.Available = latest[i] > installed[i]
			break
		}
	}
	return result, nil
}

func (s *Server) handleCheckUpdate(w http.ResponseWriter, r *http.Request) {
	info, err := checkLatestRelease(r.Context(), updateHTTPClient, githubLatestRelease, config.AppVersion)
	if err != nil {
		writeErr(w, http.StatusBadGateway, "UPDATE_CHECK_FAILED", "Could not check GitHub releases")
		return
	}
	info.CanApply, info.ApplyReason = canApplyServerUpdate()
	writeJSON(w, http.StatusOK, info)
}

func canApplyServerUpdate() (bool, string) {
	if runtime.GOOS != "linux" || runtime.GOARCH != "amd64" {
		return false, "Run tako update on the computer and complete installation there."
	}
	executable, err := os.Executable()
	if err != nil {
		return false, "Cannot identify the Tako installation."
	}
	kind, err := releaseinstall.TakoKind(executable, os.Getenv("HOME"))
	if err != nil || kind != "server" {
		return false, "Update Tako on the computer; desktop installation requires local confirmation."
	}
	return true, ""
}

func (s *Server) requireUpdateAccess(w http.ResponseWriter, r *http.Request) bool {
	if s.Auth == nil || !s.Auth.AuthenticateRequest(r, false) {
		writeErr(w, http.StatusForbidden, "SESSION_REQUIRED", "An authenticated Tako session is required")
		return false
	}
	return true
}

func (s *Server) handleStartLinuxUpdate(w http.ResponseWriter, r *http.Request) {
	if !s.requireUpdateAccess(w, r) {
		return
	}
	if runtime.GOOS != "linux" || runtime.GOARCH != "amd64" {
		writeErr(w, http.StatusNotImplemented, "UPDATE_UNSUPPORTED", "Web updates require Linux amd64")
		return
	}
	executable, err := os.Executable()
	if err != nil {
		writeErr(w, 500, "UPDATE_FAILED", "Cannot locate Tako executable")
		return
	}
	kind, err := releaseinstall.TakoKind(executable, os.Getenv("HOME"))
	if err != nil || kind != "server" {
		writeErr(w, 400, "UPDATE_UNSUPPORTED", "Web update requires a server installation in ~/.local/bin; use tako update on the machine")
		return
	}
	for _, tool := range []string{"sh", "curl", "jq", "tar", "sha256sum"} {
		if _, err := exec.LookPath(tool); err != nil {
			writeErr(w, 400, "UPDATE_DEPENDENCY_MISSING", "Install "+tool+" on the server before updating")
			return
		}
	}
	paths, err := config.DefaultPaths()
	if err != nil {
		writeErr(w, 500, "UPDATE_FAILED", "Cannot resolve update log path")
		return
	}
	logPath := filepath.Join(paths.DataDir, "web-update.log")
	if !webUpdateRunning.CompareAndSwap(false, true) {
		writeErr(w, 409, "UPDATE_IN_PROGRESS", "An update is already running")
		return
	}
	log, err := os.OpenFile(logPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0600)
	if err != nil {
		webUpdateRunning.Store(false)
		writeErr(w, 500, "UPDATE_FAILED", "Cannot open update log")
		return
	}
	defer log.Close()
	// A daemon in a systemd unit must start its updater outside that unit: restart kills its processes.
	servicePID, serviceErr := exec.Command("systemctl", "--user", "show", "tako-daemon.service", "--property=MainPID", "--value").Output()
	managed := serviceErr == nil && strings.TrimSpace(string(servicePID)) == strconv.Itoa(os.Getpid())
	var cmd *exec.Cmd
	if managed {
		args := []string{"--user", "--wait", "--collect", "--unit", "tako-web-update", "--property=StandardOutput=append:" + logPath, "--property=StandardError=append:" + logPath}
		for _, key := range []string{"HOME", "PATH", "TAKO_HOME"} {
			if value, ok := os.LookupEnv(key); ok {
				args = append(args, "--setenv="+key+"="+value)
			}
		}
		args = append(args, "--", "sh", "-c", `"$1" update; result=$?; printf '\nTAKO_UPDATE_EXIT=%s\n' "$result"; exit "$result"`, "tako-update", executable)
		cmd = exec.Command("systemd-run", args...)
	} else {
		cmd = exec.Command("sh", "-c", `"$1" update; result=$?; printf '\nTAKO_UPDATE_EXIT=%s\n' "$result"; exit "$result"`, "tako-update", executable)
	}
	cmd.Stdin = nil
	cmd.Stdout, cmd.Stderr = log, log
	configureUpdateProcess(cmd)
	if err := cmd.Start(); err != nil {
		webUpdateRunning.Store(false)
		writeErr(w, 500, "UPDATE_FAILED", "Could not start updater")
		return
	}
	go func() {
		err := cmd.Wait()
		if managed && err != nil {
			// systemd-run can fail before the transient service writes its exit marker.
			f, openErr := os.OpenFile(logPath, os.O_APPEND|os.O_WRONLY, 0600)
			if openErr == nil {
				_, _ = fmt.Fprintln(f, "TAKO_UPDATE_EXIT=1")
				_ = f.Close()
			}
		}
		webUpdateRunning.Store(false)
	}()
	writeJSON(w, http.StatusAccepted, map[string]string{"status": "started", "log": logPath})
}

func (s *Server) handleLinuxUpdateProgress(w http.ResponseWriter, r *http.Request) {
	if !s.requireUpdateAccess(w, r) {
		return
	}
	paths, err := config.DefaultPaths()
	if err != nil {
		writeErr(w, 500, "UPDATE_FAILED", "Cannot resolve update log path")
		return
	}
	f, err := os.Open(filepath.Join(paths.DataDir, "web-update.log"))
	if err != nil {
		writeJSON(w, 200, map[string]string{"status": "idle"})
		return
	}
	defer f.Close()
	if info, err := f.Stat(); err == nil && info.Size() > 16384 {
		_, _ = f.Seek(-16384, io.SeekEnd)
	}
	data, err := io.ReadAll(io.LimitReader(f, 16384))
	if err != nil {
		writeErr(w, 500, "UPDATE_FAILED", "Cannot read update log")
		return
	}
	status := "running"
	if strings.Contains(string(data), "TAKO_UPDATE_EXIT=0\n") {
		status = "finished"
	} else if strings.Contains(string(data), "TAKO_UPDATE_EXIT=") {
		status = "failed"
	}
	result := map[string]any{"status": status, "log": string(data)}
	matches := updateDownloadLine.FindAllStringSubmatch(string(data), -1)
	if len(matches) > 0 {
		last := matches[len(matches)-1]
		percent, _ := strconv.ParseInt(last[1], 10, 64)
		downloaded, _ := strconv.ParseInt(last[2], 10, 64)
		total, _ := strconv.ParseInt(last[3], 10, 64)
		if percent >= 0 && percent <= 100 && downloaded >= 0 && total > 0 && downloaded <= total {
			result["percent"], result["downloaded"], result["total"] = percent, downloaded, total
		}
	}
	writeJSON(w, 200, result)
}

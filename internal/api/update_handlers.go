package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/cianpixel/tako/internal/config"
)

const githubLatestRelease = "https://api.github.com/repos/cianpixel/tako/releases/latest"
const githubReleasesPage = "https://github.com/cianpixel/tako/releases/latest"

var updateHTTPClient = &http.Client{Timeout: 8 * time.Second}

type updateInfo struct {
	CurrentVersion string `json:"current_version"`
	LatestVersion  string `json:"latest_version,omitempty"`
	Available      bool   `json:"available"`
	ReleaseURL     string `json:"release_url,omitempty"`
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
	writeJSON(w, http.StatusOK, info)
}

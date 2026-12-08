package api

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
	"path"
	"strings"
	"sync"

	"github.com/cianpixel/tako/internal/config"
	"github.com/cianpixel/tako/internal/uiembed"
)

type embeddedUIManifest struct {
	BuildID       string           `json:"build_id"`
	Version       string           `json:"version"`
	IndexHTML     string           `json:"index_html"`
	StartupAssets map[string]int64 `json:"startup_assets,omitempty"`
}

var (
	uiManifestOnce   sync.Once
	cachedUIManifest embeddedUIManifest
)

func loadEmbeddedUIManifest() embeddedUIManifest {
	uiManifestOnce.Do(func() {
		cachedUIManifest.Version = config.AppVersion
		distFS, err := uiembed.DistFS()
		if err != nil {
			return
		}
		indexBytes, err := fs.ReadFile(distFS, "index.html")
		if err != nil {
			return
		}
		cachedUIManifest.IndexHTML = string(indexBytes)

		if rawMeta, mErr := fs.ReadFile(distFS, "ui-manifest.json"); mErr == nil {
			var parsed struct {
				BuildID       string           `json:"build_id"`
				StartupAssets map[string]int64 `json:"startup_assets"`
			}
			if json.Unmarshal(rawMeta, &parsed) == nil && parsed.BuildID != "" {
				cachedUIManifest.BuildID = parsed.BuildID
				cachedUIManifest.StartupAssets = parsed.StartupAssets
				return
			}
		}
		sum := sha256.Sum256(indexBytes)
		cachedUIManifest.BuildID = hex.EncodeToString(sum[:8])
	})
	return cachedUIManifest
}

// handleUIBundleManifest returns the PC daemon's exact embedded UI build_id and entry HTML
// so P2P clients connected via Tako Hub can dynamically run this PC's own UI version
// even when Tako Hub itself has never been redeployed.
func (s *Server) handleUIBundleManifest(w http.ResponseWriter, r *http.Request) {
	m := loadEmbeddedUIManifest()
	if m.BuildID == "" || m.IndexHTML == "" {
		writeErr(w, http.StatusNotFound, "UI_BUNDLE_MISSING", "Embedded UI bundle not found on host")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, m)
}

// handleUIBundleAsset streams a static UI asset (gunzipped cleanly) from the PC's embedded
// `internal/uiembed/dist` over WebRTC P2P so the browser Service Worker can cache it locally.
func (s *Server) handleUIBundleAsset(w http.ResponseWriter, r *http.Request) {
	rawPath := strings.TrimSpace(r.URL.Query().Get("path"))
	cleaned := strings.TrimPrefix(path.Clean("/"+rawPath), "/")
	if cleaned == "" || cleaned == "." || strings.Contains(cleaned, "..") {
		writeErr(w, http.StatusBadRequest, "INVALID_ASSET_PATH", "invalid asset path")
		return
	}

	distFS, err := uiembed.DistFS()
	if err != nil {
		writeErr(w, http.StatusNotFound, "UI_DIST_UNAVAILABLE", err.Error())
		return
	}

	if rawBytes, err := fs.ReadFile(distFS, cleaned); err == nil {
		w.Header().Set("Content-Type", assetContentType(cleaned))
		if strings.HasPrefix(cleaned, "assets/") {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(rawBytes)
		return
	}

	if gzBytes, err := fs.ReadFile(distFS, cleaned+".gz"); err == nil {
		gr, gErr := gzip.NewReader(bytes.NewReader(gzBytes))
		if gErr != nil {
			writeErr(w, http.StatusInternalServerError, "GUNZIP_FAILED", gErr.Error())
			return
		}
		defer gr.Close()
		w.Header().Set("Content-Type", assetContentType(cleaned))
		if strings.HasPrefix(cleaned, "assets/") {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		}
		w.WriteHeader(http.StatusOK)
		_, _ = io.Copy(w, gr)
		return
	}

	writeErr(w, http.StatusNotFound, "ASSET_NOT_FOUND", "asset not found in host UI bundle")
}

package api

import (
	"bytes"
	"encoding/json"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"

	"github.com/cianpixel/tako/internal/uiembed"
)

func TestUIBundleManifestAndAssetServing(t *testing.T) {
	srv := &Server{}

	// 1. Fetch manifest and verify build_id + stamped index_html
	req := httptest.NewRequest(http.MethodGet, "/api/v1/ui-bundle/manifest", nil)
	rec := httptest.NewRecorder()
	srv.handleUIBundleManifest(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK from manifest endpoint, got %d: %s", rec.Code, rec.Body.String())
	}

	var manifest struct {
		BuildID       string           `json:"build_id"`
		Version       string           `json:"version"`
		IndexHTML     string           `json:"index_html"`
		StartupAssets map[string]int64 `json:"startup_assets"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &manifest); err != nil {
		t.Fatalf("unmarshal manifest failed: %v", err)
	}
	if manifest.BuildID == "" {
		t.Fatal("expected non-empty ui-bundle build_id")
	}
	if !strings.Contains(manifest.IndexHTML, manifest.BuildID) {
		t.Fatalf("expected index_html to embed build_id %q", manifest.BuildID)
	}
	if len(manifest.StartupAssets) == 0 {
		t.Fatal("missing startup sizes for download progress")
	}
	for name, size := range manifest.StartupAssets {
		asset := httptest.NewRecorder()
		srv.handleUIBundleAsset(asset, httptest.NewRequest(http.MethodGet, "/api/v1/ui-bundle/asset?path=/"+name, nil))
		if asset.Code != http.StatusOK || int64(asset.Body.Len()) != size {
			t.Fatalf("startup asset %s: expected %d bytes, received %d (status %d)", name, size, asset.Body.Len(), asset.Code)
		}
	}

	// 2. Extract main JS bundle path from index_html and fetch gunzipped via handleUIBundleAsset
	re := regexp.MustCompile(`src="(\.?/assets/[^"]+\.js)"`)
	m := re.FindStringSubmatch(manifest.IndexHTML)
	if len(m) < 2 {
		t.Fatalf("could not find /assets/*.js entry script in index_html: %s", manifest.IndexHTML)
	}

	assetReq := httptest.NewRequest(http.MethodGet, "/api/v1/ui-bundle/asset?path="+m[1], nil)
	assetRec := httptest.NewRecorder()
	srv.handleUIBundleAsset(assetRec, assetReq)

	if assetRec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK for asset %s, got %d: %s", m[1], assetRec.Code, assetRec.Body.String())
	}
	if ct := assetRec.Header().Get("Content-Type"); !strings.Contains(ct, "javascript") {
		t.Fatalf("expected javascript Content-Type, got %q", ct)
	}
	if assetRec.Body.Len() < 1000 {
		t.Fatalf("expected gunzipped JS asset bytes, got only %d bytes", assetRec.Body.Len())
	}

	// 3. Verify directory traversal is blocked
	badReq := httptest.NewRequest(http.MethodGet, "/api/v1/ui-bundle/asset?path=../../go.mod", nil)
	badRec := httptest.NewRecorder()
	srv.handleUIBundleAsset(badRec, badReq)
	if badRec.Code != http.StatusNotFound && badRec.Code != http.StatusBadRequest {
		t.Fatalf("expected traversal rejection, got %d", badRec.Code)
	}
}

func TestUIBundleBotMascotsAreImages(t *testing.T) {
	srv := &Server{}
	dist, err := uiembed.DistFS()
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"A1", "E1", "M1"} {
		t.Run(name, func(t *testing.T) {
			matches, err := fs.Glob(dist, "assets/"+name+"-*.webp")
			if err != nil || len(matches) != 1 {
				t.Fatalf("expected bundled mascot %s, found %v: %v", name, matches, err)
			}
			out := httptest.NewRecorder()
			srv.handleUIBundleAsset(out, httptest.NewRequest(http.MethodGet, "/api/v1/ui-bundle/asset?path="+matches[0], nil))
			if out.Code != http.StatusOK || out.Header().Get("Content-Type") != "image/webp" || !bytes.HasPrefix(out.Body.Bytes(), []byte("RIFF")) {
				t.Fatalf("invalid mascot asset: status=%d type=%q", out.Code, out.Header().Get("Content-Type"))
			}
		})
	}
}

// Package tako exposes build metadata shared by the desktop, daemon and Hub.
package tako

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
)

// Embed the manifest so direct Go builds also use the repository version without
// code generation, linker flags or access to the source checkout at runtime.
//
//go:embed package.json
var manifest []byte

var appVersion = func() string {
	version, err := readVersion(manifest)
	if err != nil {
		panic(err)
	}
	return version
}()

// Version returns the application version from the root package.json at build time.
func Version() string { return appVersion }

func readVersion(data []byte) (string, error) {
	var pkg struct {
		Version string `json:"version"`
	}
	if err := json.Unmarshal(data, &pkg); err != nil {
		return "", fmt.Errorf("read Tako package.json: %w", err)
	}
	// Windows resource and installer versions use three decimal uint16 components.
	parts := strings.Split(pkg.Version, ".")
	if len(parts) == 3 {
		valid := true
		for _, part := range parts {
			n, err := strconv.ParseUint(part, 10, 16)
			if err != nil || strconv.FormatUint(n, 10) != part {
				valid = false
			}
		}
		if valid {
			return pkg.Version, nil
		}
	}
	return "", fmt.Errorf("invalid Tako version %q in root package.json: expected X.Y.Z with each component 0-65535", pkg.Version)
}

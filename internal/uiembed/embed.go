package uiembed

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var embeddedFS embed.FS

func DistFS() (fs.FS, error) {
	return fs.Sub(embeddedFS, "dist")
}

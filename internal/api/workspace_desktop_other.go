//go:build !windows

package api

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/url"
	"os/exec"
	"runtime"
	"strings"
)

func writeWorkspaceClipboard(paths []string, cut bool) error {
	if runtime.GOOS == "darwin" {
		cmd := exec.Command("osascript", "-l", "JavaScript", "-e", `ObjC.import('AppKit'); function run(argv) { var p=$.NSPasteboard.generalPasteboard; p.clearContents; var files=argv.map(function(path){return $.NSURL.fileURLWithPath(path)}); if(!p.writeObjects(files))throw Error('Cannot write file clipboard'); }`, "--")
		cmd.Args = append(cmd.Args, paths...)
		return cmd.Run()
	}
	var data strings.Builder
	if cut {
		data.WriteString("cut\n")
	} else {
		data.WriteString("copy\n")
	}
	for _, path := range paths {
		data.WriteString((&url.URL{Scheme: "file", Path: path}).String() + "\n")
	}
	var cmd *exec.Cmd
	if binary, err := exec.LookPath("wl-copy"); err == nil {
		cmd = exec.Command(binary, "--type", "x-special/gnome-copied-files")
	} else if binary, err := exec.LookPath("xclip"); err == nil {
		cmd = exec.Command(binary, "-selection", "clipboard", "-t", "x-special/gnome-copied-files")
	} else {
		return errors.New("install wl-copy or xclip to use the system file clipboard")
	}
	cmd.Stdin = strings.NewReader(data.String())
	return cmd.Run()
}
func readWorkspaceClipboard() ([]string, bool, error) {
	if runtime.GOOS == "darwin" {
		out, err := exec.Command("osascript", "-l", "JavaScript", "-e", `ObjC.import('AppKit'); var values=$.NSPasteboard.generalPasteboard.readObjectsForClassesOptions([$.NSURL],{}); var paths=[]; if(values)for(var i=0;i<values.count;i++){var value=values.objectAtIndex(i);if(value.isFileURL)paths.push(ObjC.unwrap(value.path));} JSON.stringify(paths);`).Output()
		if err != nil {
			return nil, false, err
		}
		var paths []string
		err = json.Unmarshal(out, &paths)
		return paths, false, err
	}
	var cmd *exec.Cmd
	if binary, err := exec.LookPath("wl-paste"); err == nil {
		cmd = exec.Command(binary, "--type", "x-special/gnome-copied-files")
	} else if binary, err := exec.LookPath("xclip"); err == nil {
		cmd = exec.Command(binary, "-selection", "clipboard", "-o", "-t", "x-special/gnome-copied-files")
	} else {
		return nil, false, errors.New("system file clipboard is unavailable")
	}
	data, err := cmd.Output()
	if err != nil {
		return nil, false, err
	}
	lines := bytes.Split(bytes.TrimSpace(data), []byte{'\n'})
	cut := len(lines) > 0 && string(lines[0]) == "cut"
	paths := []string{}
	for _, line := range lines[1:] {
		value, err := url.Parse(string(line))
		if err != nil || value.Scheme != "file" || value.Host != "" {
			return nil, false, errors.New("invalid clipboard file URL")
		}
		paths = append(paths, value.Path)
	}
	return paths, cut, nil
}
func openWorkspaceExternal(path string, choose bool) error {
	var cmd *exec.Cmd
	if runtime.GOOS == "darwin" {
		if choose {
			out, err := exec.Command("osascript", "-e", `POSIX path of (choose application with prompt "Open file with…" as alias)`).Output()
			if err != nil {
				return err
			}
			cmd = exec.Command("open", "-a", strings.TrimSpace(string(out)), path)
		} else {
			cmd = exec.Command("open", path)
		}
	} else if choose {
		cmd = exec.Command("gio", "open", path)
	} else {
		cmd = exec.Command("xdg-open", path)
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	go cmd.Wait()
	return nil
}

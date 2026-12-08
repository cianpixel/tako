package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

type noticeRecord struct {
	Name     string   `json:"name"`
	Version  string   `json:"version"`
	Licenses []string `json:"licenses"`
}

type collector struct {
	repo    repository
	output  string
	records []noticeRecord
	seen    map[string]bool
}

func licenseFiles(directory string) ([]string, error) {
	files, err := os.ReadDir(directory)
	if err != nil {
		return nil, err
	}
	var paths []string
	for _, file := range files {
		name := strings.ToUpper(file.Name())
		if !file.IsDir() && (strings.HasPrefix(name, "LICENSE") || strings.HasPrefix(name, "LICENCE") || strings.HasPrefix(name, "COPYING") || strings.HasPrefix(name, "NOTICE")) {
			paths = append(paths, filepath.Join(directory, file.Name()))
		}
	}
	return paths, nil
}

var identifierPattern = regexp.MustCompile(`[^a-zA-Z0-9._-]`)

func (c *collector) add(name, version, directory string, extra ...string) error {
	identifier := identifierPattern.ReplaceAllString(name+"@"+version, "_")
	if c.seen[identifier] {
		return nil
	}
	files, err := licenseFiles(directory)
	if err != nil {
		return err
	}
	files = append(files, extra...)
	if len(files) == 0 && name == "github.com/mattn/go-localereader" && version == "v0.0.1" {
		supplement := c.repo.path("third_party", "licenses", "go-localereader")
		var metadata provenance
		if err := readJSON(filepath.Join(supplement, "source.json"), &metadata); err != nil {
			return err
		}
		if err := checkFile(filepath.Join(supplement, "LICENSE"), metadata.SHA256); err != nil {
			return err
		}
		files = []string{filepath.Join(supplement, "LICENSE"), filepath.Join(supplement, "source.json")}
	}
	if len(files) == 0 {
		return fmt.Errorf("no license file for %s@%s", name, version)
	}
	dest := filepath.Join(c.output, "licenses", identifier)
	if err := os.MkdirAll(dest, 0o755); err != nil {
		return err
	}
	record := noticeRecord{Name: name, Version: version}
	for _, path := range files {
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		if err := os.WriteFile(filepath.Join(dest, filepath.Base(path)), data, 0o644); err != nil {
			return err
		}
		record.Licenses = append(record.Licenses, "licenses/"+identifier+"/"+filepath.Base(path))
	}
	c.records = append(c.records, record)
	c.seen[identifier] = true
	return nil
}

type goModule struct {
	Path, Version, Dir string
	Main               bool
	Replace            *goModule
}

func (c *collector) collectGo(desktop bool) error {
	configurations := []struct{ directory, pkg, tags string }{{c.repo.root, "./cmd/tako", ""}}
	if desktop {
		configurations = append(configurations, struct{ directory, pkg, tags string }{
			c.repo.path("apps", "desktop"), ".", "production",
		})
	}
	modules := make(map[string]goModule)
	for _, configuration := range configurations {
		args := []string{"list", "-deps", "-json"}
		if configuration.tags != "" {
			args = append(args, "-tags", configuration.tags)
		}
		data, err := command(configuration.directory, "go", append(args, configuration.pkg)...)
		if err != nil {
			return err
		}
		decoder := json.NewDecoder(bytes.NewReader(data))
		for {
			var pkg struct{ Module *goModule }
			err := decoder.Decode(&pkg)
			if errors.Is(err, io.EOF) {
				break
			}
			if err != nil {
				return err
			}
			if pkg.Module != nil && !pkg.Module.Main && pkg.Module.Path != "github.com/cianpixel/tako" {
				modules[pkg.Module.Path] = *pkg.Module
			}
		}
	}
	version, err := command(c.repo.root, "go", "env", "GOVERSION")
	if err != nil {
		return err
	}
	directory, err := command(c.repo.root, "go", "env", "GOROOT")
	if err != nil {
		return err
	}
	if err := c.add("Go", strings.TrimSpace(string(version)), strings.TrimSpace(string(directory))); err != nil {
		return err
	}
	for _, module := range modules {
		directory := module.Dir
		if module.Replace != nil {
			directory = module.Replace.Dir
		}
		version := module.Version
		if version == "" {
			version = "local"
		}
		if err := c.add(module.Path, version, directory); err != nil {
			return err
		}
	}
	return nil
}

func (c *collector) collectUI() error {
	data, err := command(c.repo.root, "pnpm", "--dir", "apps/ui", "licenses", "list", "--prod", "--json")
	if err != nil {
		return err
	}
	var groups map[string][]struct {
		Name     string   `json:"name"`
		Versions []string `json:"versions"`
		Paths    []string `json:"paths"`
	}
	if err := json.Unmarshal(data, &groups); err != nil {
		return err
	}
	for _, group := range groups {
		for _, pkg := range group {
			if len(pkg.Versions) != len(pkg.Paths) {
				return fmt.Errorf("pnpm license paths/versions mismatch for %s", pkg.Name)
			}
			for i, version := range pkg.Versions {
				if err := c.add(pkg.Name, version, pkg.Paths[i]); err != nil {
					return err
				}
			}
		}
	}
	var fonts []struct {
		Name          string `json:"name"`
		Asset         string `json:"asset"`
		SHA256        string `json:"sha256"`
		License       string `json:"license"`
		LicenseSHA256 string `json:"license_sha256"`
	}
	metadata := c.repo.path("third_party", "licenses", "fonts.json")
	if err := readJSON(metadata, &fonts); err != nil {
		return err
	}
	directory := c.repo.path("apps", "ui", "src", "assets", "fonts")
	for _, font := range fonts {
		if !safeName(font.Asset) || !safeName(font.License) {
			return errors.New("unsafe font asset path")
		}
		if err := checkFile(filepath.Join(directory, font.Asset), font.SHA256); err != nil {
			return err
		}
		license, err := os.ReadFile(filepath.Join(directory, font.License))
		if err != nil {
			return err
		}
		if err := checked(canonical(license), font.LicenseSHA256); err != nil {
			return err
		}
		if err := c.add(font.Name, "asset-sha256-"+font.SHA256[:12], directory, filepath.Join(directory, font.License), metadata); err != nil {
			return err
		}
	}
	return nil
}

func (r repository) notices(output string, bundled, desktop bool) error {
	output, err := filepath.Abs(output)
	if err != nil {
		return err
	}
	files, err := os.ReadDir(output)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if len(files) != 0 {
		return errors.New("notice output must be empty; use a fresh staging directory")
	}
	if err := os.MkdirAll(output, 0o755); err != nil {
		return err
	}
	projectLicense, err := os.ReadFile(r.path("LICENSE"))
	if err != nil {
		return fmt.Errorf("read Tako license: %w", err)
	}
	if err := os.WriteFile(filepath.Join(output, "LICENSE"), projectLicense, 0o644); err != nil {
		return err
	}
	c := collector{repo: r, output: output, seen: make(map[string]bool)}
	if err := c.collectGo(desktop); err != nil {
		return err
	}
	if err := c.collectUI(); err != nil {
		return err
	}
	if bundled {
		manifest, err := r.readManifest()
		if err != nil {
			return err
		}
		if err := r.verifyRuntime(); err != nil {
			return err
		}
		if err := c.add("Microsoft.Windows.Console.ConPTY", manifest.Version, r.runtimeDir(), filepath.Join(r.runtimeDir(), "manifest.json")); err != nil {
			return err
		}
	}
	sort.Slice(c.records, func(i, j int) bool {
		if c.records[i].Name == c.records[j].Name {
			return c.records[i].Version < c.records[j].Version
		}
		return c.records[i].Name < c.records[j].Name
	})
	var text strings.Builder
	text.WriteString("Tako third-party software notices\n\ngo-pty includes local changes; see https://github.com/cianpixel/tako/tree/main/third_party/go-pty\n\n")
	for _, record := range c.records {
		fmt.Fprintf(&text, "%s %s\n", record.Name, record.Version)
		for _, path := range record.Licenses {
			fmt.Fprintf(&text, "  %s\n", path)
		}
	}
	metadata, err := jsonBytes(c.records)
	if err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(output, "third-party-inventory.json"), metadata, 0o644); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(output, "THIRD_PARTY_NOTICES.txt"), []byte(text.String()), 0o644); err != nil {
		return err
	}
	fmt.Printf("Collected licenses for %d dependencies in %s\n", len(c.records), output)
	return nil
}

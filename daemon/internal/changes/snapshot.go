// Package changes captures bounded text changes within a selected Git folder.
// Snapshots stay in memory; Git's index and the working tree are never modified.
package changes

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/sergey-telpuk/agentik/daemon/internal/childenv"
)

const maxFile = 512 * 1024
const maxTotal = 8 * 1024 * 1024
const maxFiles = 1000
const MaxDiff = 20 * 1024

type Snapshot struct {
	files   map[string][]byte
	skipped map[string]bool
	Notice  string
}

type boundedBuffer struct {
	bytes.Buffer
	limit int
}

func (b *boundedBuffer) Write(p []byte) (int, error) {
	if len(p) > b.limit-b.Len() {
		return 0, fmt.Errorf("capture limit exceeded")
	}
	return b.Buffer.Write(p)
}

func Capture(ctx context.Context, folder string) Snapshot {
	s := Snapshot{files: map[string][]byte{}, skipped: map[string]bool{}}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", ".")
	cmd.Dir = folder
	for _, e := range childenv.Filter(os.Environ()) {
		if !strings.HasPrefix(e, "GIT_") {
			cmd.Env = append(cmd.Env, e)
		}
	}
	var output boundedBuffer
	output.limit = 256 * 1024
	cmd.Stdout = &output
	if err := cmd.Run(); err != nil {
		s.Notice = "File comparison is unavailable: select a folder inside a Git repository with Git installed."
		s.files = nil
		return s
	}
	root, err := os.OpenRoot(folder)
	if err != nil {
		s.Notice = "The working folder could not be read."
		s.files = nil
		return s
	}
	defer root.Close()
	total := 0
	for _, path := range strings.Split(output.String(), "\x00") {
		if path == "" {
			continue
		}
		if _, ok := s.files[path]; ok {
			continue
		}
		if len(s.files)+len(s.skipped) >= maxFiles {
			s.files = nil
			s.Notice = "File comparison skipped: the folder exceeds the 1,000-file capture limit."
			return s
		}
		info, err := root.Lstat(path)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil || !info.Mode().IsRegular() || info.Size() > maxFile || strings.ContainsAny(path, "\r\n\t") {
			s.skipped[path] = true
			continue
		}
		f, err := root.Open(path)
		if err != nil {
			s.skipped[path] = true
			continue
		}
		data, err := io.ReadAll(io.LimitReader(f, maxFile+1))
		f.Close()
		if err != nil || len(data) > maxFile || bytes.IndexByte(data, 0) >= 0 || !utf8.Valid(data) {
			s.skipped[path] = true
			continue
		}
		total += len(data)
		if total > maxTotal {
			s.files = nil
			s.Notice = "File comparison skipped: text files exceed the 8 MiB capture limit."
			return s
		}
		s.files[path] = data
	}
	if len(s.skipped) > 0 {
		s.Notice = "Some files were skipped (binary, symlink, unreadable, or larger than 512 KiB)."
	}
	return s
}

// Compare reports changes during the response, including concurrent edits from
// other tools. It does not claim that every edit was made by the agent.
func Compare(before, after Snapshot) (diff, notice string, truncated bool) {
	if before.files == nil {
		return "", before.Notice, false
	}
	if after.files == nil {
		return "", after.Notice, false
	}
	notice = before.Notice
	if after.Notice != "" {
		notice = after.Notice
	}
	paths := map[string]bool{}
	for p := range before.files {
		paths[p] = true
	}
	for p := range after.files {
		paths[p] = true
	}
	sorted := make([]string, 0, len(paths))
	for p := range paths {
		sorted = append(sorted, p)
	}
	sort.Strings(sorted)
	var out strings.Builder
	for _, p := range sorted {
		if before.skipped[p] || after.skipped[p] {
			continue
		}
		a, aok := before.files[p]
		b, bok := after.files[p]
		if aok == bok && bytes.Equal(a, b) {
			continue
		}
		oldName, newName := "a/"+p, "b/"+p
		if !aok {
			oldName = "/dev/null"
		}
		if !bok {
			newName = "/dev/null"
		}
		al, bl := lines(a), lines(b)
		prefix := 0
		for prefix < len(al) && prefix < len(bl) && al[prefix] == bl[prefix] {
			prefix++
		}
		endA, endB := len(al), len(bl)
		for endA > prefix && endB > prefix && al[endA-1] == bl[endB-1] {
			endA--
			endB--
		}
		start := max(0, prefix-3)
		changeEndA, changeEndB := endA, endB
		endA = min(len(al), endA+3)
		endB = min(len(bl), endB+3)
		var part strings.Builder
		fmt.Fprintf(&part, "diff --git a/%s b/%s\n", p, p)
		if !aok {
			part.WriteString("new file mode 100644\n")
		}
		if !bok {
			part.WriteString("deleted file mode 100644\n")
		}
		fmt.Fprintf(&part, "--- %s\n+++ %s\n", oldName, newName)
		astart, bstart := start+1, start+1
		if endA == start {
			astart = start
		}
		if endB == start {
			bstart = start
		}
		fmt.Fprintf(&part, "@@ -%d,%d +%d,%d @@\n", astart, endA-start, bstart, endB-start)
		for i := start; i < prefix; i++ {
			writeLine(&part, ' ', al[i])
		}
		// One bounded hunk keeps this linear even for generated files.
		for i := prefix; i < changeEndA; i++ {
			writeLine(&part, '-', al[i])
		}
		for i := prefix; i < changeEndB; i++ {
			writeLine(&part, '+', bl[i])
		}
		for i := changeEndA; i < endA; i++ {
			writeLine(&part, ' ', al[i])
		}
		if out.Len()+part.Len() > MaxDiff {
			return out.String(), "The diff exceeds the display limit; additional changes are omitted.", true
		}
		out.WriteString(part.String())
	}
	return out.String(), notice, false
}
func lines(b []byte) []string {
	if len(b) == 0 {
		return nil
	}
	a := strings.SplitAfter(string(b), "\n")
	if a[len(a)-1] == "" {
		a = a[:len(a)-1]
	}
	return a
}
func writeLine(b *strings.Builder, prefix byte, line string) {
	b.WriteByte(prefix)
	b.WriteString(line)
	if !strings.HasSuffix(line, "\n") {
		b.WriteString("\n\\ No newline at end of file\n")
	}
}

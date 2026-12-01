package changes

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func repo(t *testing.T) string {
	t.Helper()
	d := t.TempDir()
	c := exec.Command("git", "init", "-q", d)
	if out, err := c.CombinedOutput(); err != nil {
		t.Fatalf("git: %v %s", err, out)
	}
	return d
}
func put(t *testing.T, d, p, s string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(d, p), []byte(s), 0600); err != nil {
		t.Fatal(err)
	}
}
func TestCapturePerResponse(t *testing.T) {
	d := repo(t)
	put(t, d, "existing.txt", "already dirty\nold\ncontext\n")
	put(t, d, "removed.txt", "gone\n")
	put(t, d, "unchanged.txt", "keep\n")
	before := Capture(context.Background(), d)
	put(t, d, "existing.txt", "already dirty\nnew\ncontext\n")
	put(t, d, "new.txt", "added\n")
	os.Remove(filepath.Join(d, "removed.txt"))
	diff, notice, trunc := Compare(before, Capture(context.Background(), d))
	for _, want := range []string{"-old\n+new\n", "+added\n", "-gone\n", "--- /dev/null", "+++ /dev/null"} {
		if !strings.Contains(diff, want) {
			t.Fatalf("missing %q: %s", want, diff)
		}
	}
	if notice != "" || trunc || strings.Contains(diff, "+already dirty") || strings.Contains(diff, "unchanged.txt") {
		t.Fatalf("unexpected: %q %v %s", notice, trunc, diff)
	}
	// The generated diff can be applied back to exactly the captured baseline.
	put(t, d, "existing.txt", "already dirty\nold\ncontext\n")
	put(t, d, "removed.txt", "gone\n")
	os.Remove(filepath.Join(d, "new.txt"))
	c := exec.Command("git", "apply", "--check", "-")
	c.Dir = d
	c.Stdin = strings.NewReader(diff)
	if out, err := c.CombinedOutput(); err != nil {
		t.Fatalf("invalid patch: %v %s\n%s", err, out, diff)
	}
}
func TestCaptureLimitsAndIsolation(t *testing.T) {
	d := repo(t)
	outside := t.TempDir()
	put(t, outside, "secret", "do not read")
	os.Symlink(filepath.Join(outside, "secret"), filepath.Join(d, "link"))
	put(t, d, "binary", "a\x00b")
	put(t, d, ".gitignore", "ignored\n")
	put(t, d, "ignored", "private")
	before := Capture(context.Background(), d)
	put(t, d, "binary", "now text")
	diff, notice, _ := Compare(before, Capture(context.Background(), d))
	if diff != "" || notice == "" {
		t.Fatalf("skip: %q %q", diff, notice)
	}
	if _, ok := before.files["ignored"]; ok {
		t.Fatal("captured ignored file")
	}
	if _, ok := before.files["link"]; ok {
		t.Fatal("followed symlink")
	}
	none := Capture(context.Background(), outside)
	if none.files != nil || none.Notice == "" {
		t.Fatal("non-git folder was captured")
	}
	put(t, d, "huge.txt", strings.Repeat("long line\n", 10000))
	_, notice, truncated := Compare(Capture(context.Background(), repo(t)), Capture(context.Background(), d))
	if !truncated || notice == "" {
		t.Fatal("large diff not marked")
	}
}

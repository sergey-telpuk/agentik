package webrtc

import (
	"strings"
	"testing"
)

func TestRejectMixedFingerprintAlgorithms(t *testing.T) {
	good := "a=fingerprint:sha-256 " + strings.TrimSuffix(strings.Repeat("AB:", 32), ":")
	for _, bad := range []string{"a=fingerprint:sha-1 AB:CD", "a=fingerprint:sha-384 AB:CD", "a=fingerprint:sha-512 AB:CD"} {
		for _, sdp := range []string{good + "\r\n" + bad, bad + "\r\n" + good} {
			if _, err := ExtractFingerprint(sdp); err == nil {
				t.Fatal("accepted mixed fingerprint algorithms")
			}
		}
	}
}

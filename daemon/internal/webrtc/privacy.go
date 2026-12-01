package webrtc

import "strings"

// privateCandidate only exposes the TURN endpoint. Related addresses are
// diagnostic metadata, not needed to connect, and can reveal the local IP.
func privateCandidate(candidate string) string {
	fields := strings.Fields(candidate)
	if len(fields) < 8 || fields[6] != "typ" || fields[7] != "relay" {
		return ""
	}
	for i := 8; i+1 < len(fields); i += 2 {
		switch fields[i] {
		case "raddr":
			fields[i+1] = "0.0.0.0"
		case "rport":
			fields[i+1] = "0"
		}
	}
	return strings.Join(fields, " ")
}

func privateSDP(sdp string) string {
	lines := strings.Split(sdp, "\n")
	out := make([]string, 0, len(lines))
	for _, line := range lines {
		line = strings.TrimSuffix(line, "\r")
		if strings.HasPrefix(line, "a=candidate:") {
			candidate := privateCandidate(strings.TrimPrefix(line, "a="))
			if candidate == "" {
				continue
			}
			line = "a=" + candidate
		}
		out = append(out, line)
	}
	return strings.Join(out, "\r\n")
}

// tlsTURNOnly prevents cleartext TURN authentication and host discovery.
func tlsTURNOnly(servers []ICEServer) []ICEServer {
	var out []ICEServer
	for _, server := range servers {
		var urls []string
		for _, url := range server.URLs {
			if strings.HasPrefix(url, "turns:") {
				urls = append(urls, url)
			}
		}
		if len(urls) > 0 {
			server.URLs = urls
			out = append(out, server)
		}
	}
	return out
}

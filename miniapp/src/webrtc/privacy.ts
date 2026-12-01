/** Expose only TURN endpoints; related addresses can contain the local IP. */
export function privateCandidate(candidate: string): string | null {
  const fields = candidate.trim().split(/\s+/);
  if (fields.length < 8 || fields[6] !== "typ" || fields[7] !== "relay") return null;
  for (let i = 8; i + 1 < fields.length; i += 2) {
    if (fields[i] === "raddr") fields[i + 1] = "0.0.0.0";
    if (fields[i] === "rport") fields[i + 1] = "0";
  }
  return fields.join(" ");
}

export function privateSDP(sdp: string): string {
  return sdp.split(/\r?\n/).flatMap((line) => {
    if (!line.startsWith("a=candidate:")) return [line];
    const candidate = privateCandidate(line.slice(2));
    return candidate === null ? [] : [`a=${candidate}`];
  }).join("\r\n");
}

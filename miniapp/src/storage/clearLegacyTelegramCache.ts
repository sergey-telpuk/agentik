/** Delete the old SDK cache without reading or persisting any launch data. */
export function clearLegacyTelegramCache(): void {
  try {
    // eslint-disable-next-line no-restricted-globals -- one-way removal of the SDK secret cache
    sessionStorage.removeItem("tapps/launchParams");
  } catch { /* Web storage may be unavailable. */ }
}

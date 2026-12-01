/** Decorative working indicator; the adjacent text supplies the status. */
export function BroccoliSpinner() {
  return <svg className="broccoli-spinner" viewBox="0 0 32 32" width="22" height="22" aria-hidden="true" focusable="false">
    <path d="M14 15h5l-1 8 4 5H10l4-7z" fill="#8dab43" />
    <path d="m15 22-6-7m8 7 6-8" fill="none" stroke="#8dab43" strokeWidth="4" strokeLinecap="round" />
    <path d="M7 19a6 6 0 0 1-3-11 6 6 0 0 1 8-4 6 6 0 0 1 11 2 6 6 0 0 1 5 10 5 5 0 0 1-8 3 6 6 0 0 1-8 1 5 5 0 0 1-5-1" fill="#53751c" />
    <path d="M7 10a3 3 0 0 1 4-2m4-1a3 3 0 0 1 4 1m3 3a3 3 0 0 1 3 2" fill="none" stroke="#b4ce65" strokeWidth="2" strokeLinecap="round" />
  </svg>;
}

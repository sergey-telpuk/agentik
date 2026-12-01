import codex from "../assets/brands/codex.svg";
import cursor from "../assets/brands/cursor.svg";
import openai from "../assets/brands/openai.svg";
import claude from "../assets/brands/claude.svg";

/** Bundled marks: no requests to a third-party image service. Text remains the accessible label. */
export function BrandIcon({ name }: { name: string }) {
  const key = name.toLowerCase();
  const src = /codex/.test(key) ? codex
    : /cursor/.test(key) ? cursor
    : /claude|sonnet|opus|haiku/.test(key) ? claude
    : /chatgpt|openai|gpt|^o[134](?:-|$)/.test(key) ? openai
    : null;
  return src ? <img className="brand-icon" src={src} width="22" height="22" alt="" aria-hidden="true" /> : null;
}

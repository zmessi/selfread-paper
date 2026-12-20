from __future__ import annotations

import re

INLINE_CODE_RE = re.compile(r"`[^`\n]+`")
INLINE_MATH_RE = re.compile(r"(?<!\$)\$(?!\$)([^$\n]+?)(?<!\$)\$(?!\$)")


def protect_inline_elements(text: str) -> tuple[str, dict[str, str]]:
    """Replace inline code and complex inline LaTeX formulas with safe placeholders."""
    mapping: dict[str, str] = {}
    code_idx = 0
    math_idx = 0

    def repl_code(m: re.Match[str]) -> str:
        nonlocal code_idx
        code_idx += 1
        token = f"[[CODE_{code_idx}]]"
        mapping[token] = m.group(0)
        return token

    def repl_math(m: re.Match[str]) -> str:
        nonlocal math_idx
        inner = m.group(1)
        # Keep tiny single variables readable if simple, protect complex formulas
        if len(inner) <= 6 and "\\" not in inner and "_" not in inner and "^" not in inner:
            return m.group(0)
        math_idx += 1
        token = f"[[MATH_{math_idx}]]"
        mapping[token] = m.group(0)
        return token

    protected = INLINE_CODE_RE.sub(repl_code, text)
    protected = INLINE_MATH_RE.sub(repl_math, protected)
    return protected, mapping


def verify_and_restore(translated: str, mapping: dict[str, str]) -> tuple[str, list[str]]:
    """Restore placeholders and report any missing tokens."""
    missing: list[str] = []
    restored = translated
    for token, original in mapping.items():
        if token in restored:
            restored = restored.replace(token, original)
        else:
            missing.append(token)
    return restored, missing

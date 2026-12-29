"""Incremental extractor for live markdown prose streaming from structured JSON answers.

Reads raw provider chunks without mutating them, emitting decoded prose deltas from
"type": "markdown" -> "text": "..." blocks as soon as the first character arrives.
Falls back cleanly to raw prose when a provider ignores JSON formatting.
"""
from __future__ import annotations

_SIMPLE_ESCAPES = {
    '"': '"',
    '\\': '\\',
    '/': '/',
    'b': '\b',
    'f': '\f',
    'n': '\n',
    'r': '\r',
    't': '\t',
}
_HEX = frozenset('0123456789abcdefABCDEF')


class _Container:
    __slots__ = ('kind', 'expect', 'current_key', 'is_blocks_array', 'is_block_obj', 'block_type', 'buffered_text', 'emitted_text')

    def __init__(self, kind: str, *, is_blocks_array: bool = False, is_block_obj: bool = False):
        self.kind = kind
        self.expect = 'key_or_end' if kind == '{' else 'value_or_end'
        self.current_key: str | None = None
        self.is_blocks_array = is_blocks_array
        self.is_block_obj = is_block_obj
        self.block_type: str | None = None
        self.buffered_text: list[str] = []
        self.emitted_text = False


class StreamProseExtractor:
    """Stateful single-pass extractor for readable markdown prose from raw LLM streams."""

    def __init__(self) -> None:
        self._mode = 'detect'  # 'detect' | 'json' | 'prose'
        self._detect_buf = ''
        self._stack: list[_Container] = []
        self._in_string = False
        self._string_role = 'skip'  # 'key' | 'type' | 'text' | 'skip'
        self._string_buf: list[str] = []
        self._escape_state = 0  # 0=normal, 1=after '\', 2=collecting \uXXXX
        self._hex_buf: list[str] = []
        self._high_surrogate: int | None = None
        self._emitted_any = False
        self._need_block_sep = False
        self._in_primitive = False
        self._json_done = False

    def feed(self, chunk: str) -> str:
        """Process one raw chunk from the provider and return any newly readable prose."""
        if not chunk:
            return ''
        out: list[str] = []
        if self._mode == 'prose':
            return chunk
        if self._mode == 'detect':
            chunk = self._detect_mode(chunk, out)
            if self._mode == 'prose':
                if chunk:
                    out.append(chunk)
                return ''.join(out)
            if self._mode != 'json' or not chunk:
                return ''.join(out)
        self._feed_json(chunk, out)
        return ''.join(out)

    def flush(self) -> str:
        """Flush any buffered tail at end of stream."""
        out: list[str] = []
        if self._mode == 'detect' and self._detect_buf:
            text = self._detect_buf.lstrip('\ufeff')
            self._detect_buf = ''
            stripped = text.lstrip()
            if stripped and not stripped.startswith(('{', '[', '```')):
                self._mode = 'prose'
                out.append(text)
            return ''.join(out)
        if self._high_surrogate is not None:
            self._emit_string_char('\ufffd', out)
            self._high_surrogate = None
        if self._escape_state == 2 and self._hex_buf:
            self._emit_string_char('\\u' + ''.join(self._hex_buf), out)
            self._hex_buf.clear()
            self._escape_state = 0
        elif self._escape_state == 1:
            self._emit_string_char('\\', out)
            self._escape_state = 0
        return ''.join(out)

    def _detect_mode(self, chunk: str, out: list[str]) -> str:
        self._detect_buf += chunk
        text = self._detect_buf.lstrip('\ufeff')
        stripped = text.lstrip()
        if not stripped:
            return ''
        first = stripped[0]
        if first in '{[':
            self._mode = 'json'
            self._detect_buf = ''
            return stripped
        if first == '`':
            # Possible markdown code fence such as ```json\n{...}
            if len(stripped) < 3 and all(c == '`' for c in stripped):
                return ''
            if stripped.startswith('```'):
                newline = stripped.find('\n')
                if newline == -1:
                    if len(stripped) <= 24:
                        return ''
                    # Too long for a fence header without newline: treat as plain prose.
                    self._mode = 'prose'
                    self._detect_buf = ''
                    return text
                after = stripped[newline + 1:].lstrip()
                if not after:
                    return ''
                if after[0] in '{[':
                    self._mode = 'json'
                    self._detect_buf = ''
                    return after
                self._mode = 'prose'
                self._detect_buf = ''
                return text
        # Plain prose (not JSON or JSON code fence).
        self._mode = 'prose'
        self._detect_buf = ''
        return text

    def _emit_prose(self, text: str, out: list[str], container: _Container) -> None:
        if not text:
            return
        if self._need_block_sep and self._emitted_any:
            out.append('\n\n')
            self._need_block_sep = False
        out.append(text)
        self._emitted_any = True
        container.emitted_text = True

    def _emit_string_char(self, text: str, out: list[str]) -> None:
        if self._string_role == 'skip':
            return
        if self._string_role == 'key':
            if len(self._string_buf) < 64:
                self._string_buf.append(text)
            return
        if self._string_role == 'type':
            if len(self._string_buf) < 64:
                self._string_buf.append(text)
            return
        # self._string_role == 'text'
        container = self._stack[-1]
        if container.block_type == 'markdown':
            self._emit_prose(text, out, container)
        elif container.block_type is None:
            container.buffered_text.append(text)

    def _flush_pending_surrogate(self, out: list[str]) -> None:
        if self._high_surrogate is not None:
            self._emit_string_char('\ufffd', out)
            self._high_surrogate = None

    def _finish_string(self, out: list[str]) -> None:
        self._flush_pending_surrogate(out)
        role = self._string_role
        self._in_string = False
        self._string_role = 'skip'
        if not self._stack:
            self._string_buf.clear()
            return
        top = self._stack[-1]
        if role == 'key':
            top.current_key = ''.join(self._string_buf)
            self._string_buf.clear()
            top.expect = 'colon'
            return
        if role == 'type':
            value = ''.join(self._string_buf)
            self._string_buf.clear()
            top.block_type = value
            if value == 'markdown' and top.buffered_text:
                self._emit_prose(''.join(top.buffered_text), out, top)
            top.buffered_text.clear()
        elif role == 'text':
            if top.emitted_text:
                self._need_block_sep = True
        else:
            self._string_buf.clear()
        top.expect = 'comma_or_end'
        if top.kind == '{':
            top.current_key = None

    def _start_string(self) -> None:
        self._in_string = True
        self._escape_state = 0
        self._hex_buf.clear()
        self._high_surrogate = None
        self._string_buf.clear()
        if not self._stack:
            self._string_role = 'skip'
            return
        top = self._stack[-1]
        if top.kind == '{' and top.expect == 'key_or_end':
            self._string_role = 'key'
        elif top.kind == '{' and top.expect == 'value' and top.is_block_obj:
            if top.current_key == 'type':
                self._string_role = 'type'
            elif top.current_key == 'text' and top.block_type in (None, 'markdown'):
                self._string_role = 'text'
            else:
                self._string_role = 'skip'
        else:
            self._string_role = 'skip'

    def _feed_json(self, chunk: str, out: list[str]) -> None:
        for ch in chunk:
            if self._json_done:
                return
            if self._in_string:
                self._feed_string_char(ch, out)
                continue
            if self._in_primitive:
                if ch in ' \t\r\n,}]':
                    self._in_primitive = False
                    if self._stack:
                        self._stack[-1].expect = 'comma_or_end'
                        if self._stack[-1].kind == '{':
                            self._stack[-1].current_key = None
                else:
                    continue
            if ch in ' \t\r\n':
                continue
            if ch == '"':
                self._start_string()
                continue
            if ch == '{':
                is_block_obj = bool(self._stack and self._stack[-1].kind == '[' and self._stack[-1].is_blocks_array)
                self._stack.append(_Container('{', is_block_obj=is_block_obj))
                continue
            if ch == '[':
                if not self._stack:
                    is_blocks_array = True
                else:
                    parent = self._stack[-1]
                    is_blocks_array = (
                        len(self._stack) == 1
                        and parent.kind == '{'
                        and parent.expect == 'value'
                        and parent.current_key == 'blocks'
                    )
                self._stack.append(_Container('[', is_blocks_array=is_blocks_array))
                continue
            if ch == '}':
                if self._stack and self._stack[-1].kind == '{':
                    closed = self._stack.pop()
                    if closed.emitted_text:
                        self._need_block_sep = True
                    closed.buffered_text.clear()
                    if not self._stack:
                        self._json_done = True
                    else:
                        parent = self._stack[-1]
                        parent.expect = 'comma_or_end'
                        if parent.kind == '{':
                            parent.current_key = None
                continue
            if ch == ']':
                if self._stack and self._stack[-1].kind == '[':
                    self._stack.pop()
                    if not self._stack:
                        self._json_done = True
                    else:
                        parent = self._stack[-1]
                        parent.expect = 'comma_or_end'
                        if parent.kind == '{':
                            parent.current_key = None
                continue
            if ch == ':':
                if self._stack and self._stack[-1].kind == '{':
                    self._stack[-1].expect = 'value'
                continue
            if ch == ',':
                if self._stack:
                    top = self._stack[-1]
                    top.expect = 'key_or_end' if top.kind == '{' else 'value_or_end'
                    if top.kind == '{':
                        top.current_key = None
                continue
            # Primitive value (number, true, false, null).
            self._in_primitive = True

    def _feed_string_char(self, ch: str, out: list[str]) -> None:
        if self._escape_state == 0:
            if ch == '\\':
                self._escape_state = 1
                return
            if ch == '"':
                self._finish_string(out)
                return
            self._flush_pending_surrogate(out)
            self._emit_string_char(ch, out)
            return

        if self._escape_state == 1:
            if ch == 'u':
                self._escape_state = 2
                self._hex_buf.clear()
                return
            self._escape_state = 0
            self._flush_pending_surrogate(out)
            mapped = _SIMPLE_ESCAPES.get(ch)
            if mapped is not None:
                self._emit_string_char(mapped, out)
            else:
                # Preserve unescaped LaTeX sequences such as \ce{H2O}, \alpha, \{.
                self._emit_string_char('\\' + ch, out)
            return

        # self._escape_state == 2: collecting 4 hex digits for \uXXXX
        if ch in _HEX:
            self._hex_buf.append(ch)
            if len(self._hex_buf) == 4:
                code = int(''.join(self._hex_buf), 16)
                self._hex_buf.clear()
                self._escape_state = 0
                if 0xD800 <= code <= 0xDBFF:
                    self._flush_pending_surrogate(out)
                    self._high_surrogate = code
                elif 0xDC00 <= code <= 0xDFFF and self._high_surrogate is not None:
                    combined = 0x10000 + ((self._high_surrogate - 0xD800) << 10) + (code - 0xDC00)
                    self._high_surrogate = None
                    self._emit_string_char(chr(combined), out)
                else:
                    self._flush_pending_surrogate(out)
                    self._emit_string_char(chr(code) if not (0xD800 <= code <= 0xDFFF) else '\ufffd', out)
            return

        # Non-hex after \u (for example \underbrace in unescaped LaTeX).
        partial = ''.join(self._hex_buf)
        self._hex_buf.clear()
        self._escape_state = 0
        self._flush_pending_surrogate(out)
        if ch == '"':
            self._emit_string_char('\\u' + partial, out)
            self._finish_string(out)
        elif ch == '\\':
            self._emit_string_char('\\u' + partial, out)
            self._escape_state = 1
        else:
            self._emit_string_char('\\u' + partial + ch, out)

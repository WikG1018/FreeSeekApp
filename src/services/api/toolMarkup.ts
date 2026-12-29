const tags = ['calls', 'function_calls', 'tool_calls', 'invoke', 'parameter']
const markers = tags.flatMap((tag) => ['<|dsml|' + tag, '</|dsml|' + tag])
const attributes = ['<|dsml|invokename=', '<|dsml|parametername=']
const normalize = (s: string) =>
  s
    .replace(/\s/g, '')
    .replace(/[|｜│‖]+/g, '|')
    .toLowerCase()

/** Treat DSML in assistant prose as inert text, never as permission to invoke a tool.
 * Keep just a possible tag prefix between chunks, not the argument values or the whole answer.
 * Inline code and fenced examples are user-visible. */
export class ToolTextFilter {
  private tag = ''
  private hidden = ''
  private code = ''
  private ticks = ''
  private escaped = false
  detected = false

  get pending() {
    return !!this.tag
  }

  private endTicks() {
    const ticks = this.ticks
    if (!ticks) {
      return
    }
    this.ticks = ''
    if (this.code) {
      if (this.code === ticks || (this.code.length >= 3 && ticks.startsWith(this.code))) {
        this.code = ''
      }
    } else if (ticks[0] === '`' || ticks.length >= 3) {
      this.code = ticks
    }
  }

  push(chunk: string): string {
    if (!chunk) {
      return ''
    }
    if (!this.tag && !this.ticks && !this.escaped && !this.code && !/[<`~\\]/.test(chunk)) {
      return this.hidden ? '' : chunk
    }
    let out = ''
    for (const ch of chunk) {
      if (this.tag) {
        if (ch !== '<') {
          this.tag += ch
          if (ch === '>') {
            const tag = normalize(this.tag.slice(0, -1).split(/\s+name\s*=/i, 1)[0])
            if (markers.includes(tag)) {
              this.detected = true
              if (tag.startsWith('</')) {
                if (tag === '</|dsml|' + this.hidden) {
                  this.hidden = ''
                }
              } else if (!this.hidden) {
                this.hidden = tag.slice('<|dsml|'.length)
              }
            } else if (!this.hidden) {
              out += this.tag
            }
            this.tag = ''
            continue
          }
          const prefix = normalize(this.tag)
          if (
            this.tag.length <= 192 &&
            (markers.some((marker) => marker.startsWith(prefix)) ||
              attributes.some((name) => name.startsWith(prefix) || prefix.startsWith(name)))
          ) {
            continue
          }
          if (!this.hidden) {
            out += this.tag
          }
          this.tag = ''
          continue
        }
        if (!this.hidden) {
          out += this.tag
        }
        this.tag = ''
      }
      if (this.hidden) {
        if (ch === '<') {
          this.tag = '<'
        }
        continue
      }
      if (this.ticks && ch !== this.ticks[0]) {
        this.endTicks()
      }
      if (!this.escaped && (ch === '`' || ch === '~')) {
        this.ticks += ch
      } else if (!this.code && !this.escaped && ch === '<') {
        this.tag = '<'
        continue
      } else if (ch === '\n' && this.code.length < 3) {
        this.code = ''
      }
      this.escaped = !this.escaped && ch === '\\'
      out += ch
    }
    return out
  }

  finish(): string {
    const tail = this.tag
    this.tag = ''
    if (/^<\/?\|dsml/.test(normalize(tail))) {
      this.detected = true
      return ''
    }
    return this.hidden ? '' : tail
  }
}

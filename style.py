from pathlib import Path

PATCH = """
/* Naprawa ciągłej linii wykresu (bez szczerb i kresek) */
.segLines line {
  stroke-dasharray: none !important;
  stroke-dashoffset: 0 !important;
  stroke-linecap: round;
  stroke-linejoin: round;
}

/* Wzrost/spadek od poprzedniego punktu w tooltipie wykresu */
.cTip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}
.cDelta {
  font-size: 0.85em;
  font-weight: 600;
}
.cDelta.up { color: #22C55E; }
.cDelta.dn { color: #EF4444; }
.cDelta.flat { color: #94A3B8; }
"""

def main():
    css_path = Path("style.css")
    content = css_path.read_text(encoding="utf-8")
    if ".cDelta" in content and ".segLines line" in content:
        print("Reguły już są w style.css")
        return
    base = content.rstrip()
    if ".segLines line" in base:
        extra = """
/* Wzrost/spadek od poprzedniego punktu w tooltipie wykresu */
.cTip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}
.cDelta {
  font-size: 0.85em;
  font-weight: 600;
}
.cDelta.up { color: #22C55E; }
.cDelta.dn { color: #EF4444; }
.cDelta.flat { color: #94A3B8; }
"""
        css_path.write_text(base + "\n" + extra.lstrip(), encoding="utf-8")
    else:
        css_path.write_text(base + "\n" + PATCH.lstrip(), encoding="utf-8")
    print("Zaktualizowano style.css")

if __name__ == "__main__":
    main()

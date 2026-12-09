"""Design tokens for the three SpecHub directions (single source of truth).

`python3 build.py` writes `<dir>/tokens.css` (with contrast ratios as comments) and
`<dir>/contrast.md`, and fails if any checked pair is below WCAG AA.
"""

STATUSES = [
    # key, German label (UI), meaning
    ('approved', 'Freigegeben', 'spec revision approved, ADR accepted'),
    ('draft', 'Entwurf', 'draft revision, proposed ADR'),
    ('review', 'In Prüfung', 'revision or task in review'),
    ('stale', 'Veraltet', 'plan/task bound to an older revision'),
    ('removed', 'Entfernt', 'requirement/criterion removed in a later revision'),
    ('uncovered', 'Nicht abgedeckt', 'requirement without task'),
    ('covered', 'Abgedeckt', 'requirement linked to at least one task'),
    ('done', 'Erledigt', 'all linked tasks done, no evidence yet'),
    ('evidenced', 'Mit Nachweis', 'done and backed by PR/commit/test evidence'),
    ('todo', 'Offen', 'task status'),
    ('progress', 'In Arbeit', 'task status'),
    ('blocked', 'Blockiert', 'task status'),
]

# Status sets: (fg text, soft bg, solid mark). fg must reach 4.5:1 on bg and on surface,
# solid must reach 3:1 on surface (non-text: dots, bars, borders).
ST_LIGHT = {
    'approved': ('#11673a', '#e4f4ea', '#1d8a4e'),
    'draft': ('#4a5260', '#eef0f3', '#7a8392'),
    'review': ('#5a2db5', '#f1ebfd', '#7c52e0'),
    'stale': ('#7f4a00', '#fff2d6', '#b07400'),
    'removed': ('#8f1c15', '#f8e3e1', '#b8281f'),
    'uncovered': ('#ae2417', '#fdecea', '#dd4436'),
    'covered': ('#09597a', '#e2f2f8', '#1782a8'),
    'done': ('#11673a', '#e8f6ed', '#2c9a5e'),
    'evidenced': ('#0a5530', '#d3efdd', '#127540'),
    'todo': ('#4a5260', '#eef0f3', '#7a8392'),
    'progress': ('#1f4bb0', '#e8eefd', '#3b6ee0'),
    'blocked': ('#ae2417', '#fdecea', '#dd4436'),
}
ST_DARK = {
    'approved': ('#86dca6', '#12301f', '#3fb871'),
    'draft': ('#b6bdc9', '#252b35', '#8a94a4'),
    'review': ('#cdb8ff', '#2b2050', '#a283f5'),
    'stale': ('#f2c76e', '#36290f', '#d9a030'),
    'removed': ('#ffa59d', '#40191a', '#e5534b'),
    'uncovered': ('#ffaa9f', '#421b16', '#f06a5c'),
    'covered': ('#86d4ef', '#0f2e3b', '#3aa9d0'),
    'done': ('#93e2b1', '#13321f', '#4cc47f'),
    'evidenced': ('#aaf1c5', '#0c3b22', '#2fbf6b'),
    'todo': ('#b6bdc9', '#252b35', '#8a94a4'),
    'progress': ('#a3bcff', '#1a2650', '#6c8ff0'),
    'blocked': ('#ffaa9f', '#421b16', '#f06a5c'),
}
# Direction C: same hues, warmer and softer backgrounds.
ST_LIGHT_C = dict(ST_LIGHT, **{
    'draft': ('#55504a', '#f1eee9', '#8a8379'),
    'todo': ('#55504a', '#f1eee9', '#8a8379'),
    'review': ('#5a2db5', '#f0eafe', '#7c52e0'),
})
ST_DARK_C = dict(ST_DARK, **{
    'draft': ('#c3bcc9', '#2c2833', '#948c9e'),
    'todo': ('#c3bcc9', '#2c2833', '#948c9e'),
})

DIRECTIONS = {
    'A-praezise': {
        'name': 'A „Präzise“',
        'fonts': {
            'sans': ("'SH Inter'", 'inter'),
            'heading': ("'SH Source Serif'", 'source-serif-4'),
            'mono': ("'SH Source Code'", 'source-code-pro'),
        },
        'sans_fallback': "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
        'heading_fallback': "Georgia, 'Times New Roman', serif",
        'type': {  # size, line-height
            'xs': ('11px', '16px'), 'sm': ('12.5px', '18px'), 'base': ('14px', '22px'),
            'prose': ('15px', '24px'), 'md': ('16px', '24px'), 'lg': ('19px', '26px'),
            'xl': ('24px', '30px'), '2xl': ('30px', '36px'),
        },
        'radii': {'sm': '3px', 'md': '6px', 'lg': '8px', 'pill': '999px'},
        'layout': {'topbar-h': '52px', 'sidebar-w': '232px', 'content-max': '780px',
                   'panel-w': '384px'},
        'light': {
            'bg': '#ffffff', 'surface': '#ffffff', 'surface-2': '#f6f7f9',
            'surface-3': '#eaedf2', 'fg': '#14171c', 'fg-muted': '#545b67',
            'border': '#e1e4e9', 'border-strong': '#868e9b', 'accent': '#2443c4',
            'accent-hover': '#1a3399', 'accent-fg': '#ffffff', 'accent-soft': '#edf0fd',
            'accent-soft-fg': '#1d38a8', 'focus': '#2443c4', 'selection': '#d4ddfb',
            'shadow-1': '0 1px 2px rgba(20,23,28,.06)',
            'shadow-2': '0 2px 8px rgba(20,23,28,.08), 0 1px 2px rgba(20,23,28,.06)',
            'shadow-3': '0 12px 32px rgba(20,23,28,.14), 0 2px 6px rgba(20,23,28,.08)',
        },
        'dark': {
            'bg': '#0f1217', 'surface': '#141820', 'surface-2': '#1a1f28',
            'surface-3': '#252b36', 'fg': '#e7eaf0', 'fg-muted': '#a2aab7',
            'border': '#2a303b', 'border-strong': '#6c7585', 'accent': '#8fa7ff',
            'accent-hover': '#b2c2ff', 'accent-fg': '#0c1020', 'accent-soft': '#1c2545',
            'accent-soft-fg': '#bac8ff', 'focus': '#8fa7ff', 'selection': '#2a3a72',
            'shadow-1': '0 1px 2px rgba(0,0,0,.4)',
            'shadow-2': '0 2px 10px rgba(0,0,0,.45)',
            'shadow-3': '0 14px 36px rgba(0,0,0,.6)',
        },
        'st_light': ST_LIGHT, 'st_dark': ST_DARK,
    },
    'B-struktur': {
        'name': 'B „Struktur“',
        'fonts': {
            'sans': ("'SH Source Sans'", 'source-sans-3'),
            'heading': ("'SH Source Sans'", 'source-sans-3'),
            'mono': ("'SH JetBrains Mono'", 'jetbrains-mono'),
        },
        'sans_fallback': "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
        'heading_fallback': "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
        'type': {
            'xs': ('11px', '15px'), 'sm': ('12px', '17px'), 'base': ('13.5px', '20px'),
            'prose': ('14px', '21px'), 'md': ('15px', '22px'), 'lg': ('17px', '24px'),
            'xl': ('20px', '26px'), '2xl': ('24px', '30px'),
        },
        'radii': {'sm': '2px', 'md': '4px', 'lg': '6px', 'pill': '999px'},
        'layout': {'topbar-h': '38px', 'sidebar-w': '272px', 'content-max': '920px',
                   'panel-w': '344px'},
        'light': {
            'bg': '#eef0f3', 'surface': '#ffffff', 'surface-2': '#f5f6f8',
            'surface-3': '#dde3ea', 'fg': '#191d22', 'fg-muted': '#535b66',
            'border': '#d7dbe1', 'border-strong': '#7e8692', 'accent': '#0a6b75',
            'accent-hover': '#07535b', 'accent-fg': '#ffffff', 'accent-soft': '#e0f1f2',
            'accent-soft-fg': '#065058', 'focus': '#c2410c', 'selection': '#c9e9ec',
            'shadow-1': '0 1px 0 rgba(25,29,34,.06)',
            'shadow-2': '0 2px 6px rgba(25,29,34,.10)',
            'shadow-3': '0 10px 28px rgba(25,29,34,.18)',
        },
        'dark': {
            'bg': '#0d1013', 'surface': '#15191e', 'surface-2': '#1a1f25',
            'surface-3': '#25303a', 'fg': '#dde3e9', 'fg-muted': '#9aa4b0',
            'border': '#29313a', 'border-strong': '#68727e', 'accent': '#4cc3ca',
            'accent-hover': '#7fd7dc', 'accent-fg': '#062a2d', 'accent-soft': '#10333a',
            'accent-soft-fg': '#93e2e6', 'focus': '#ff9a52', 'selection': '#1b4a52',
            'shadow-1': '0 1px 0 rgba(0,0,0,.5)',
            'shadow-2': '0 2px 8px rgba(0,0,0,.5)',
            'shadow-3': '0 12px 30px rgba(0,0,0,.65)',
        },
        'st_light': ST_LIGHT, 'st_dark': ST_DARK,
    },
    'C-klar': {
        'name': 'C „Klar & freundlich“',
        'fonts': {
            'sans': ("'SH Atkinson Next'", 'atkinson-hyperlegible-next'),
            'heading': ("'SH Atkinson Next'", 'atkinson-hyperlegible-next'),
            'mono': ("'SH Atkinson Mono'", 'atkinson-hyperlegible-mono'),
        },
        'sans_fallback': "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
        'heading_fallback': "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
        'type': {
            'xs': ('12px', '16px'), 'sm': ('13.5px', '20px'), 'base': ('15px', '23px'),
            'prose': ('16px', '25px'), 'md': ('17px', '25px'), 'lg': ('20px', '28px'),
            'xl': ('26px', '32px'), '2xl': ('32px', '40px'),
        },
        'radii': {'sm': '6px', 'md': '10px', 'lg': '14px', 'pill': '999px'},
        'layout': {'topbar-h': '64px', 'sidebar-w': '248px', 'content-max': '840px',
                   'panel-w': '400px'},
        'light': {
            'bg': '#f6f5f2', 'surface': '#ffffff', 'surface-2': '#f1efeb',
            'surface-3': '#e8e4dd', 'fg': '#1f1d1a', 'fg-muted': '#5e5951',
            'border': '#e6e2da', 'border-strong': '#8c857a', 'accent': '#5636c9',
            'accent-hover': '#452aa6', 'accent-fg': '#ffffff', 'accent-soft': '#efebff',
            'accent-soft-fg': '#4126a8', 'focus': '#5636c9', 'selection': '#ddd5ff',
            'shadow-1': '0 1px 2px rgba(60,50,30,.06), 0 1px 1px rgba(60,50,30,.04)',
            'shadow-2': '0 4px 14px rgba(60,50,30,.08), 0 1px 3px rgba(60,50,30,.06)',
            'shadow-3': '0 18px 40px rgba(60,50,30,.14), 0 3px 8px rgba(60,50,30,.08)',
        },
        'dark': {
            'bg': '#16141a', 'surface': '#1f1d24', 'surface-2': '#26232c',
            'surface-3': '#312d38', 'fg': '#efecf3', 'fg-muted': '#b1abb9',
            'border': '#34303b', 'border-strong': '#787181', 'accent': '#b4a3ff',
            'accent-hover': '#cbbfff', 'accent-fg': '#1b1338', 'accent-soft': '#2c2550',
            'accent-soft-fg': '#d2c8ff', 'focus': '#b4a3ff', 'selection': '#3d3370',
            'shadow-1': '0 1px 2px rgba(0,0,0,.35)',
            'shadow-2': '0 6px 18px rgba(0,0,0,.4)',
            'shadow-3': '0 20px 44px rgba(0,0,0,.55)',
        },
        'st_light': ST_LIGHT_C, 'st_dark': ST_DARK_C,
    },
}

SPACE = {'0-5': '2px', '1': '4px', '1-5': '6px', '2': '8px', '3': '12px', '4': '16px',
         '5': '20px', '6': '24px', '8': '32px', '10': '40px', '12': '48px'}


def _lum(hex_):
    h = hex_.lstrip('#')
    rgb = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    lin = [c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4 for c in rgb]
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]


def ratio(a, b):
    la, lb = _lum(a), _lum(b)
    hi, lo = max(la, lb), min(la, lb)
    return (hi + 0.05) / (lo + 0.05)


def checks(pal, st):
    """(label, fg-token, bg-token, fg, bg, minimum)."""
    out = []
    def add(label, f, b, mn):
        out.append((label, f, b, pal.get(f) or f, pal.get(b) or b, mn))
    for b in ('bg', 'surface', 'surface-2', 'surface-3'):
        add('Text', 'fg', b, 4.5)
        add('Secondary text', 'fg-muted', b, 4.5)
    for b in ('bg', 'surface', 'surface-2'):
        add('Link / accent text', 'accent', b, 4.5)
    add('Primary button text', 'accent-fg', 'accent', 4.5)
    add('Accent chip text', 'accent-soft-fg', 'accent-soft', 4.5)
    for b in ('bg', 'surface', 'surface-2'):
        add('Input / control border (non-text)', 'border-strong', b, 3.0)
        add('Focus ring (non-text)', 'focus', b, 3.0)
    for k, (fg, bg, solid) in st.items():
        out.append((f'Status {k}: text on tint', f'st-{k}-fg', f'st-{k}-bg', fg, bg, 4.5))
        out.append((f'Status {k}: text on surface', f'st-{k}-fg', 'surface', fg,
                    pal['surface'], 4.5))
        out.append((f'Status {k}: mark on surface (non-text)', f'st-{k}-solid', 'surface',
                    solid, pal['surface'], 3.0))
    return out

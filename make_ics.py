#!/usr/bin/env python3
"""base.json(처음 넣은 일정)과 sched.json(새로 나온 일정)으로 ics/ 안의 구독용 캘린더를 만든다. 실행: python3 make_ics.py"""
import json, os, re, shutil, sys
from datetime import date, datetime, timedelta, timezone
here = os.path.dirname(os.path.abspath(__file__))
D = date.fromisoformat
W = '월화수목금토일'

def hid(s):
    n = 5381
    for c in s: n = ((n * 33) & 0xffffffff) ^ ord(c)
    o = ''
    while n: n, k = divmod(n, 36); o = '0123456789abcdefghijklmnopqrstuvwxyz'[k] + o
    return o or '0'

def rk(r): return re.sub(r'^제|\s', '', r)

def merge(base, new):
    """앱과 같은 규칙: 같은 회차를 바꾸고, 없으면 60일 안의 가장 가까운 예상 기간을 대신한다."""
    a = [dict(r) for r in base]; last = {}
    for d in new:
        k = rk(d.get('r', '')) or d['s']
        if k not in last or last[k].get('at', '') <= d.get('at', ''): last[k] = d
    for d in last.values():
        i = next((i for i, p in enumerate(a) if not p.get('new') and rk(p['r']) == rk(d.get('r', ''))), -1)
        if i < 0:
            c = sorted((abs((D(p['S'][0]) - D(d['s'])).days + (D(p['S'][1]) - D(d['s'])).days) / 2, i) for i, p in enumerate(a) if 'S' in p)
            if c and c[0][0] < 60: i = c[0][1]
        r = d.get('r') or (a[i]['r'] if i >= 0 else '')
        if i >= 0: a.pop(i)
        a.append({'r': r, 's': d['s'], 'e': d['e'], 'x': d.get('x', ''), 'f': d.get('f', ''), 'new': 1})
    return a

def fold(l):
    o, b = '', 0
    for c in l:
        n = len(c.encode())
        if b + n > 73: o += '\r\n '; b = 1
        o += c; b += n
    return o

def esc(s): return re.sub(r'([\\;,])', r'\\\1', s).replace('\n', '\\n')
def kd(d): x = D(d); return f'{x.year % 100}년 {x.month}월 {x.day}일 ({W[x.weekday()]})'

def build():
    base = json.load(open(here + '/base.json', encoding='utf-8')); sched = json.load(open(here + '/sched.json', encoding='utf-8'))
    by = {}
    for d in sched['sched']:
        if d.get('n') not in base: sys.exit(f"목록에 없는 과정: {d.get('n')}")
        if not (D(d['s']) <= D(d['e'])) or (d.get('x') and D(d['x']) < D(d['s'])): sys.exit(f'날짜 순서가 이상합니다: {d}')
        by.setdefault(d['n'], []).append(d)
    stamp = sched['updated'].replace('-', '') + 'T000000Z'
    old = {f[:-4]: open(f'{here}/ics/{f}', encoding='utf-8', newline='').read() for f in (os.listdir(here + '/ics') if os.path.isdir(here + '/ics') else []) if f.endswith('.ics')}
    shutil.rmtree(here + '/ics', ignore_errors=True); os.makedirs(here + '/ics'); seen = set()
    for n, o in base.items():
        kind = o['k']; HEAD = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//CDP Schedule//KO', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:' + esc(n)]
        def ev(key, d, title, body, alarms):
            L = ['BEGIN:VEVENT', f'UID:{hid(n)}-{hid(key)}@cdp-schedule', 'DTSTAMP:' + stamp, 'DTSTART;VALUE=DATE:' + d.replace('-', ''), 'DTEND;VALUE=DATE:' + (D(d) + timedelta(1)).strftime('%Y%m%d'),
                 'SUMMARY:' + esc(title), 'DESCRIPTION:' + esc(body), 'TRANSP:TRANSPARENT']
            for t in alarms: L += ['BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + esc(title), 'TRIGGER:' + t, 'END:VALARM']
            return L + ['END:VEVENT']
        def save(f, L):
            assert f not in seen, f; seen.add(f)
            with open(f'{here}/ics/{f}.ics', 'w', encoding='utf-8', newline='') as h: h.write('\r\n'.join(map(fold, HEAD + L + ['END:VCALENDAR'])) + '\r\n')
        A = ['REFRESH-INTERVAL;VALUE=DURATION:PT12H', 'X-PUBLISHED-TTL:PT12H']
        for r in merge(o['r'], by.get(n, [])):
            t = f"{n} {r['r']}".strip(); k = rk(r['r']) or r.get('s', '')
            if 'S' in r:
                b = f"접수 시작 예상 {kd(r['S'][0])} ~ {kd(r['S'][1])}\n접수 마감 예상 {kd(r['E'][0])} ~ {kd(r['E'][1])}\n{kind} 예상 {kd(r['X'][0])} ~ {kd(r['X'][1])}\n공고된 날짜가 아닙니다. 주관처 공고를 확인하세요."
                A += ev(k + 's', r['S'][0], f'[예상] {t} 접수 시작 시기', b, ['PT9H']) + ev(k + 'e', r['E'][0], f'[예상] {t} 접수 마감 시기', b, ['PT9H'])
            else:
                b = f"접수 {kd(r['s'])} ~ {kd(r['e'])}" + (f"\n{kind} {kd(r['x'])}" if r.get('x') else '') + '\n접수 전에 주관처 공고를 확인하세요.'
                R = ev(k + 's', r['s'], f'{t} 접수 시작', b, ['-P6DT15H', 'PT9H']) + ev(k + 'e', r['e'], f'{t} 접수 마감', b, ['-PT15H'])
                if r.get('x'): R += ev(k + 'x', r['x'], f'{t} {kind}', b, ['-P13DT15H'])
                A += R; save(f'{hid(n)}-{hid(k)}', R)
        save(hid(n), A)
    # 목록에서 뺀 과정과 회차: 구독한 캘린더가 오류를 내지 않고 일정만 사라지도록 빈 캘린더를 남긴다
    for f in sorted(set(old) - seen):
        with open(f'{here}/ics/{f}.ics', 'w', encoding='utf-8', newline='') as h: h.write(re.sub(r'BEGIN:VEVENT\r\n.*END:VEVENT\r\n', '', old[f], flags=re.S))
    print(len(base), '개 과정,', len(seen) - len(base), '개 확정 회차 캘린더를 만들었습니다.')

if __name__ == '__main__': build()

#!/usr/bin/env python3
"""한국금융연수원(과정별 페이지, 자격시험), 금융투자협회(시험), YBM(코딩 시험)의 공식 일정을 읽어 base.json·sched.json과 비교한다.

  python3 check_schedule.py            비교만 한다
  python3 check_schedule.py --write    새로 나왔거나 바뀐 일정을 sched.json에 넣는다

이미 있는 일정은 지우지 않는다. 바뀌지 않은 일정의 at(반영한 날)도 건드리지 않는다.
연수일정 달력에는 다음 해 과정이 거의 나오지 않으므로 과정 번호(kbi_codes.json)로 한 과정씩 확인한다.
끝날 때 '확인할 과정'과 '읽은 과정' 수를 비교해 못 읽은 것을 이름으로 알리고, 하나라도 못 읽으면 종료 코드 2를 돌려준다.
"""
import html, json, os, re, sys, time, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from make_ics import merge, rk
here = os.path.dirname(os.path.abspath(__file__))
load = lambda f: json.load(open(f'{here}/{f}', encoding='utf-8'))
TODAY = datetime.now(timezone(timedelta(hours=9))).strftime('%Y-%m-%d')
YEARS = [y for y in (int(TODAY[:4]), int(TODAY[:4]) + 1) if y >= 2027]
MAX_CHANGED = 5   # 확정 일정이 이보다 많이 바뀌어 보이면 읽기 오류일 수 있어 쓰지 않는다
KBI = 'https://www.kbi.or.kr/platformWeb/'
QUAL = {'신용분석사': '신용분석사', '여신심사역': '여신심사역', '국제금융역': '국제금융역', '자산관리사(FP)': '자산관리사FP(금융연수원-공인)',
        '신용위험분석사(CRA)': 'CRA(신용위험분석사)', '외환전문역Ⅰ종': '외환전문역(1종)', '외환전문역Ⅱ종': '외환전문역(2종)',
        '영업점 컴플라이언스 오피서(은행)': '영업점 컴플라이언스 오피서(CBCO)', '자금세탁방지 업무능력 검정시험': '자금세탁방지 업무능력 검정시험(TPAC)'}
KOFIA = {'FCF008': '펀드투자권유자문인력', 'FCD006': '파생상품투자권유자문인력', 'FWM006': '투자자산운용사', 'FWD003': 'FRM(한국금융투자협회)'}
YBM = {'https://www.ybmit.com/cos/cos_test.jsp': ('Coding Specialist (1급)', 'Coding Specialist (2급)'),
       'https://www.ybmit.com/m_about/cospro.jsp': ('Coding Specialist PRO (1급)', 'Coding Specialist PRO (2급)')}

# 원격연수 집합평가(시험장 시험) 날짜 [본평가, 추가평가]. 근거: 금융연수원 공지 '2027년도 원격연수 집합평가 관련 안내'(2026-12-04)
# 연수 종료일은 추가평가일이고 본평가는 그 1주 전이다. 새해 공지가 나오면 여기에 더한다
EXAM_DAYS = [('2027-05-09', '2027-05-16'), ('2027-06-06', '2027-06-13'), ('2027-08-01', '2027-08-08'), ('2027-09-05', '2027-09-12'), ('2027-10-17', '2027-10-24')]


def post(url, **d):
    """네 번까지 다시 시도한다. 연결이 안 되면 예외를 낸다."""
    for i in range(4):
        try:
            r = urllib.request.Request(url, urllib.parse.urlencode(d).encode(), {'User-Agent': 'Mozilla/5.0', 'X-Requested-With': 'XMLHttpRequest'})
            return urllib.request.urlopen(r, timeout=20).read().decode('utf-8', 'replace')
        except Exception:
            if i == 3: raise
            time.sleep(3 * i + 1)


def day(s):
    s = re.sub(r'\D', '', s or '')[:8]
    return datetime.strptime(s, '%Y%m%d').strftime('%Y-%m-%d') if len(s) == 8 else ''


def plain(s): return re.sub(r'\((통신|사이버|사)\)|[^0-9A-Za-z가-힣]', '', s)


TMPL = {}
def exam_day(d, code, y, k, end):
    """수료기준 표로 시험 방식을 읽는다. 시험장 시험은 본평가일, 온라인 시험은 'on', 시험장 시험인데 날짜가 공지에 없으면 '?'"""
    t = d.get('TMPL_ID')
    if code[0] == '1' or not t: return ''
    if t not in TMPL:
        TMPL[t] = html.unescape(post('https://www.kbi.or.kr/jsp/platformWeb/cmplStdTmplPreviewForCourseDetail.jsp', p_tmplId=t, p_opnYy=y, p_courCd=code[1:], p_simNum=k, p_tmplPosition='classroomMng'))
    if '집합평가' in TMPL[t]: return next((a for a, b in EXAM_DAYS if b == end), '?')
    return 'on' if '최종평가(온라인)' in re.sub(r'<[^>]+>|\s', '', TMPL[t]) else ''


# 연수 종류: 집합, 통신, 사이버, 라(비대면 실시간), 듀(대면과 온라인 중 선택). 앱은 과정 코드 첫 글자로 종류를 알기 때문에 그것과 다를 때만 h로 적는다
KIND = {'1': '집', '2': '통', '3': '사'}
KNAME = {'집': '집합연수', '통': '통신연수', '사': '인터넷연수', '라': '실시간 온라인연수', '듀': '대면·온라인연수', '?': '종류 모름'}
def kind(d, code):
    h = '라' if str(d.get('Y_STREAMING')) == '1' else '듀' if str(d.get('Y_DUAL')) == '1' else {'집합': '집', '통신': '통', '사이버': '사', 'Live': '라'}.get((d.get('N_SHRT_NM') or '').strip(), '?')
    return '' if h == KIND.get(code[0]) else h


def course(n, code, known):
    """한 과정의 모든 기수. 없는 기수는 JSON이 아닌 안내 화면이 온다."""
    out, bad = [], []
    for y in YEARS:
        want = max([int(m.group()) for r in known if r['s'][:4] in (str(y - 1), str(y)) and r['x'][:4] == str(y) and (m := re.match(r'\d+', r['r']))] or [0])
        k = miss = 0
        while miss < 2 or k < want:   # 한 기수가 비어 있어도 다음 기수까지 본다
            k += 1
            t = post(KBI + 'TrainList.do?cmd=trainCourseDetail', i_tran='02500' + code[0], i_cour=code[1:], d_opn_yy=y, o_sim_num=k)
            try: d = json.loads(t)
            except ValueError: miss += 1; continue
            d = d.get('data', d.get('ds', d)); d = d[0] if isinstance(d, list) and d else d
            if not d or str(d.get('O_SIM_NUM', '')).strip() != str(k) or not (d.get('D_OPN') or '').startswith(str(y)): miss += 1; continue
            miss = 0
            if day(d['D_OPN'])[5:7] < '03': continue   # 앱에는 3월 이후에 시작하는 기수만 담는다
            a, b = plain(n), plain(d['N_COUR'])
            if not (b.startswith(a) or n.startswith('(부산)')): bad.append(f"과정 이름이 다름: {d['N_COUR']}"); continue
            q = exam_day(d, code, y, k, day(d['D_LECT_END']))
            if q == '?': bad.append(f"{k}기 시험장 시험 날짜가 공지 목록(EXAM_DAYS)에 없음, 연수 종료일 {day(d['D_LECT_END'])}"); q = ''
            h = kind(d, code)
            if h == '?': bad.append(f"{k}기 연수 종류를 알 수 없음: {d.get('N_SHRT_NM')}. 앱에는 '연수 방식 미확인'으로 나옴")
            out.append({'q': q, 'h': h, 'n': n, 'r': f'{k}기', 's': day(d['D_TKLC_STR']), 'e': day(d['D_TKLC_END']), 'x': day(d['D_OPN']), 'f': day(d['D_LECT_END']), 'src': '한국금융연수원'})
    return out, bad


def quals():
    out = []
    for y in YEARS:
        for d in json.loads(post(KBI + 'Qual.do?cmd=qualTestScheduleList', l_pageno=1, l_listscale=300, p_sortorder='QUAL_TYPE, D_YY, I_QLFN, Q_NUM', p_dYy=y, p_qualType='', p_nQlfn=''))['ds']:
            n = QUAL.get(d['N_QLFN'].strip()); p = [re.sub(r'\D', '', v) for v in d['D_INT_ACPT_DT'].split('~')]; x = re.sub(r'\D', '', d['D_OF_APPR'])
            if not n: continue
            r = str(d['Q_SEQ']).strip(); r = f'{r[:-1]}회{r[-1]}차' if n.startswith('CRA') else r + '회'
            s, e, x = [day(f'{y}{v}') if len(v) == 4 else '' for v in (p + ['', ''])[:2] + [x]]
            if s > x: s = f'{y - 1}{s[4:]}'
            if e > x: e = f'{y - 1}{e[4:]}'
            out.append({'n': n, 'r': r, 's': s, 'e': e, 'x': x, 'f': '', 'src': '한국금융연수원'})
    return out


def kofia(code):
    L = json.loads(post('https://license.kofia.or.kr/examInfo/ajax/examYearlyMstInfo.do', rcptSttType='ALL', licenseCd=code))['examSchedList']
    return [{'n': KOFIA[code], 'r': f"{d['timeCnt']}회", 's': day(d['receiptSrtDtTm']), 'e': day(d['receiptEndDtTm']), 'x': day(d['examinationDt']), 'f': '', 'src': '금융투자협회'}
            for d in L if d['licenseCd'] == code and d['examinationDt'][:4] >= '2027']


def ybm(url):
    """1급과 2급은 회차와 날짜가 같다. 표의 접수 기간에는 연도가 있고 시험일에는 없을 때가 있어, 접수 마감일 바로 뒤의 날짜로 본다."""
    t = html.unescape(re.sub(r'(?s)<!--.*?-->|<(script|style).*?</\1>|<[^>]+>', ' ', post(url)))
    out = []
    for k, m, d, *v in re.findall(r'(\d+)\s*회\s+(?:\d{4}\.)?(\d\d)\.(\d\d)\s*\(.\)\s*\d\d:\d\d\s+(?:1 ~ \d급\s+)?(\d{4})\.(\d\d)\.(\d\d)\s*\(.\)\s*~\s*(\d{4})\.(\d\d)\.(\d\d)', t):
        s, e = '-'.join(v[:3]), '-'.join(v[3:]); x = min(f'{y}-{m}-{d}' for y in (int(v[3]), int(v[3]) + 1) if f'{y}-{m}-{d}' >= e)
        if x[:4] >= '2027': out += [{'n': n, 'r': f'{k}회', 's': s, 'e': e, 'x': x, 'f': '', 'src': 'YBM'} for n in YBM[url]]
    return out


def main():
    base, sj, codes = load('base.json'), load('sched.json'), load('kbi_codes.json')
    cur = {n: [r for r in merge(o['r'], [d for d in sj['sched'] if d['n'] == n]) if r.get('s')] for n, o in base.items()}
    found, unread, odd = [], {}, []

    def one(n):
        try: return n, *course(n, codes[n], cur[n]), ''
        except Exception as e: return n, [], [], repr(e)[:80]
    def exam(names, f):
        try: return f(), {}
        except Exception as e: return [], {n: repr(e)[:80] for n in names}
    # 금융투자협회는 한꺼번에 물으면 연결을 끊을 때가 있어 하나씩 읽는다
    with ThreadPoolExecutor(8) as t, ThreadPoolExecutor(1) as one_by_one:   # 과정마다 2~5번 읽는다. 전체 2~4분
        tests = [t.submit(exam, QUAL.values(), quals)] + [one_by_one.submit(exam, [KOFIA[c]], lambda c=c: kofia(c)) for c in KOFIA] + [t.submit(exam, YBM[u], lambda u=u: ybm(u)) for u in YBM]
        for n, L, bad, err in t.map(one, codes):
            found += L; odd += [f'{n}: {b}' for b in bad]
            if err: unread[n] = err
        for x in tests: L, u = x.result(); found += L; unread.update(u)

    # 공식 페이지가 회차 번호를 잘못 적은 경우(2026-12-29 외환전문역Ⅰ종 60회가 59회로 표시됨): 날짜가 앱과 모두 같으면 앱의 회차로 본다
    note = []; ymd = lambda r: [r['s'], r['e'], r['x']]
    for d in found:
        hit = next((r for r in cur[d['n']] if ymd(r) == ymd(d)), None)
        if hit and rk(hit['r']) != rk(d['r']): note.append(f"{d['n']}: 공식 페이지는 {d['r']}, 앱은 {hit['r']} (날짜는 같음)"); d['r'] = hit['r']
    twice = {k for k in ((d['n'], rk(d['r'])) for d in found) if sum((d['n'], rk(d['r'])) == k for d in found) > 1}
    odd += [f'{n} {r}: 같은 회차가 두 번 나옴' for n, r in twice]; found = [d for d in found if (d['n'], rk(d['r'])) not in twice]

    # 앱에 확정으로 있는 회차가 공식 페이지에서 안 보이면 그 과정은 제대로 읽은 것이 아니다
    targets = [*codes, *QUAL.values(), *KOFIA.values(), *(n for v in YBM.values() for n in v)]; seen = {(d['n'], rk(d['r'])) for d in found}
    for n in targets:
        lost = [r['r'] for r in cur[n] if r['x'] >= TODAY and (n, rk(r['r'])) not in seen]
        if lost and n not in unread: unread[n] = '앱에 있는 회차가 공식 페이지에서 안 보임: ' + ', '.join(lost)

    new, changed, fill = [], [], []; has = {(d['n'], rk(d['r'])): d for d in sj['sched']}
    for d in found:
        old = next((r for r in cur[d['n']] if rk(r['r']) == rk(d['r'])), None)
        if not (d['s'] and d['e'] and d['x'] and d['s'] <= d['e'] <= d['x'] and (not d['f'] or d['x'] <= d['f'])):
            odd.append(f"{d['n']} {d['r']}: 날짜가 비었거나 순서가 이상함 {d['s']}~{d['e']}, {d['x']}"); continue
        if not old:
            if d['e'] >= TODAY: new.append(d)
        elif [old['s'], old['e'], old['x']] != [d['s'], d['e'], d['x']]:
            if d['x'] >= TODAY: changed.append((old, d))
        elif d['x'] >= TODAY and ((d['f'] and d['f'] != old.get('f')) or (d.get('q') and d['q'] != has.get((d['n'], rk(d['r'])), {}).get('q')) or d.get('h', '') != has.get((d['n'], rk(d['r'])), {}).get('h', '')):
            was = has.get((d['n'], rk(d['r'])), {})   # 비어 있던 종료일·시험일을 채우는 것과 이미 있던 날짜가 바뀐 것을 나눈다
            (changed if (old.get('f') and d['f'] != old['f']) or (was.get('q') and was['q'] != d.get('q')) else fill).append((old, d))

    line = lambda d: f"{d['n']} {d['r']} 접수 {d['s']}~{d['e']}, 시작 {d['x']}" + (f"~{d['f']}" if d.get('f') else '') + (f", 시험 {'온라인' if d['q'] == 'on' else d['q']}" if d.get('q') else '') + (f", {KNAME[d['h']]}" if d.get('h') else '')
    print(f'확인할 과정 {len(targets)}개, 읽은 과정 {len(targets) - len(unread)}개, 공식 일정 {len(found)}개')
    none = [n for n in codes if n not in unread and not any(d['n'] == n for d in found)]
    print(f'{YEARS} 일정이 아직 없는 연수 {len(none)}개: ' + ', '.join(none))
    for t, L in (('못 읽은 과정', [f'{n}: {e}' for n, e in unread.items()]), ('사람이 볼 것', odd), ('참고', note), ('새 일정', map(line, new)),
                 ('바뀐 일정', [f'{line(a | {"n": d["n"]})} → {line(d)}' for a, d in changed]),
                 ('종료일·시험일·연수 종류를 채운 일정', [line(d) for _, d in fill])):
        L = list(L); print(f'{t} {len(L)}개'); [print('  -', x) for x in L]
    rest = [n for n in base if n not in targets]
    print(f'이 도구로 확인하지 않는 과정 {len(rest)}개: ' + ', '.join(rest))
    if '--write' in sys.argv:
        add = new + [d for _, d in fill]
        if len(changed) <= MAX_CHANGED: add += [d for _, d in changed]
        else: print(f'바뀐 일정이 {MAX_CHANGED}개를 넘어 바뀐 것은 쓰지 않았습니다. 새 일정만 넣습니다.')
        before = len(sj['sched'])
        for d in add:
            i = next((i for i, o in enumerate(sj['sched']) if o['n'] == d['n'] and rk(o['r']) == rk(d['r'])), None)
            was = sj['sched'][i] if i is not None else next((r for r in cur[d['n']] if rk(r['r']) == rk(d['r'])), None)
            same = was and all(was.get(k, '') == d[k] for k in 'sex')   # 종료일만 채울 때는 '새 일정' 알림이 가지 않게 at을 그대로 둔다
            d = {k: d[k] for k in 'nrsexfqh' if d.get(k)} | {'at': was.get('at', '') if same else TODAY, 'src': d['src']}
            if i is not None and not d.get('q') and sj['sched'][i].get('q') and same: d['q'] = sj['sched'][i]['q']
            if i is None: sj['sched'].append(d)
            else: sj['sched'][i] = d
        assert len(sj['sched']) >= before
        if add: sj['updated'] = TODAY
        if not unread: sj['checked'] = TODAY
        head = ''.join(f' {json.dumps(k)}: {json.dumps(v, ensure_ascii=False)},\n' for k, v in sj.items() if k != 'sched')
        with open(f'{here}/sched.json', 'w', encoding='utf-8') as f:
            f.write('{\n' + head + ' "sched": [\n' + ',\n'.join('  ' + json.dumps(d, ensure_ascii=False) for d in sj['sched']) + '\n ]\n}\n')
        print(f"sched.json: {before}개 → {len(sj['sched'])}개")
    return 2 if unread else 0


if __name__ == '__main__': sys.exit(main())

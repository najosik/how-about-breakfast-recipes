"""
add_vote_round.py

Registers a new vote round in monthly-vote.json - either a legacy "이달의
조식" (Breakfast of the Month) round, or the current "올해의 조식" (Breakfast
of the Year) round the Hall of Fame page runs once a year. Invoked by the
"Add vote round" GitHub Actions workflow (workflow_dispatch), itself only
triggered by the password-gated Cloudflare Worker behind the admin editor
page - this script trusts the workflow's inputs, but still validates shape
defensively (never eval()'d, never passed through a shell).

Reads ROUND_JSON from the environment (populated by the workflow from its
workflow_dispatch input), a JSON object shaped like either:
    {
      "target_year": "2026",            # YYYY, the year this round crowns
                                         # an "올해의 조식" for
      "candidates": [... 12 page_ids ...],
      "vote_start": "2026-12-20",        # YYYY-MM-DD
      "vote_end": "2026-12-31"           # YYYY-MM-DD, inclusive
    }
or the older, still-supported shape:
    {
      "target_month": "2026-08",        # YYYY-MM, the month whose posts are
                                         # the candidates
      "candidates": [... 12 page_ids ...],
      "vote_start": "2026-09-01",
      "vote_end": "2026-09-07"
    }
Exactly one of target_year / target_month must be present.

A yearly round's id is target_year itself (refuses a second round for the
same year); a monthly round's id is vote_start's "YYYY-MM" as before (refuses
a second round for the same voting month). Each candidate must be a page_id
belonging to a live (not deleted) record. winner starts unset (null) and is
only filled in later by finalize_vote_round.py once voting closes.

Usage (set by the workflow, not run manually):
    ROUND_JSON='{"target_year": "2026", "candidates": [...], ...}' \
        python add_vote_round.py
"""
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
RECIPES_PATH = os.path.join(HERE, 'recipes.json')
VOTE_PATH = os.path.join(HERE, 'monthly-vote.json')

DATE_RE = re.compile(r'^\d{4}-\d{2}-\d{2}$')
MONTH_RE = re.compile(r'^\d{4}-\d{2}$')
YEAR_RE = re.compile(r'^\d{4}$')


def main():
    raw = os.environ.get('ROUND_JSON', '')
    try:
        round_data = json.loads(raw)
    except json.JSONDecodeError as e:
        print(f'Invalid ROUND_JSON: {e}', file=sys.stderr)
        sys.exit(1)

    if not isinstance(round_data, dict):
        print('ROUND_JSON must be a JSON object.', file=sys.stderr)
        sys.exit(1)

    target_year = round_data.get('target_year')
    target_month = round_data.get('target_month')
    candidates = round_data.get('candidates')
    vote_start = round_data.get('vote_start')
    vote_end = round_data.get('vote_end')

    if bool(target_year) == bool(target_month):
        print('Exactly one of target_year / target_month must be provided.', file=sys.stderr)
        sys.exit(1)
    is_yearly = bool(target_year)
    if is_yearly and not (isinstance(target_year, str) and YEAR_RE.match(target_year)):
        print(f'Invalid target_year: {target_year!r}', file=sys.stderr)
        sys.exit(1)
    if not is_yearly and not (isinstance(target_month, str) and MONTH_RE.match(target_month)):
        print(f'Invalid target_month: {target_month!r}', file=sys.stderr)
        sys.exit(1)

    if not (isinstance(vote_start, str) and DATE_RE.match(vote_start)):
        print(f'Invalid vote_start: {vote_start!r}', file=sys.stderr)
        sys.exit(1)
    if not (isinstance(vote_end, str) and DATE_RE.match(vote_end)):
        print(f'Invalid vote_end: {vote_end!r}', file=sys.stderr)
        sys.exit(1)
    if vote_end < vote_start:
        print('vote_end must not be before vote_start.', file=sys.stderr)
        sys.exit(1)
    if not isinstance(candidates, list) or len(candidates) != 12:
        print('candidates must be a list of exactly 12 page_ids.', file=sys.stderr)
        sys.exit(1)
    candidates = [str(c) for c in candidates]
    if len(set(candidates)) != 12:
        print('candidates must be 12 distinct page_ids.', file=sys.stderr)
        sys.exit(1)

    with open(RECIPES_PATH, encoding='utf-8') as f:
        records = json.load(f)
    live_ids = {r.get('page_id') for r in records if not r.get('deleted') and r.get('page_id')}
    missing = [c for c in candidates if c not in live_ids]
    if missing:
        print(f'Unknown or deleted page_id(s): {missing}', file=sys.stderr)
        sys.exit(1)

    if os.path.exists(VOTE_PATH):
        with open(VOTE_PATH, encoding='utf-8') as f:
            vote_data = json.load(f)
    else:
        vote_data = {'rounds': []}

    round_id = target_year if is_yearly else vote_start[:7]
    if any(r.get('id') == round_id for r in vote_data['rounds']):
        scope = 'year' if is_yearly else 'voting month'
        print(f'A vote round already exists for {scope} {round_id!r}.', file=sys.stderr)
        sys.exit(1)

    new_round = {
        'id': round_id,
        'candidates': candidates,
        'vote_start': vote_start,
        'vote_end': vote_end,
        'winner': None,
    }
    if is_yearly:
        new_round['target_year'] = target_year
    else:
        new_round['target_month'] = target_month
    vote_data['rounds'].append(new_round)
    vote_data['rounds'].sort(key=lambda r: r['id'])

    with open(VOTE_PATH, 'w', encoding='utf-8') as f:
        json.dump(vote_data, f, ensure_ascii=False, indent=1)
        f.write('\n')

    target_label = f'target_year {target_year!r}' if is_yearly else f'target_month {target_month!r}'
    print(f'Added vote round {round_id!r} for {target_label}: {candidates}')


if __name__ == '__main__':
    main()

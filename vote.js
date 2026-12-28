(function () {
  'use strict';

  // Fill in after deploying the vote-api Cloudflare Worker (cloudflare-worker/vote-api.js).
  var VOTE_API_URL = 'https://misty-hill-0027.howaboutbreakfast2020.workers.dev';

  var activeSection = document.getElementById('voteActiveSection');
  var archiveContent = document.getElementById('archiveContent');
  var langToggle = document.getElementById('langToggle');

  var state = {
    rounds: [],  // every round in monthly-vote.json (legacy monthly + current yearly)
    byId: {},
    active: null, // the yearly round currently open for voting, or null
    tallies: {},  // round_id -> {page_id: count} - only fetched for yearly rounds
  };

  var MONTH_NAMES_KO = ['1월', '2월', '3월', '4월', '5월', '6월', '7월', '8월', '9월', '10월', '11월', '12월'];

  function todayKST() {
    // en-CA gives YYYY-MM-DD directly, matching how dates are stored everywhere else on the site.
    return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' });
  }

  function isYearly(r) { return !!r.target_year; }

  // The Hall of Fame page only ever runs one round at a time, and only the
  // yearly "올해의 조식" kind - legacy monthly rounds are history, listed in
  // the admin tool but never surfaced here.
  function findActiveRound(rounds) {
    var today = todayKST();
    return rounds.filter(isYearly).find(function (r) {
      return !r.winner && r.vote_start <= today && today <= r.vote_end;
    }) || null;
  }

  function votedKeyFor(roundId) {
    return 'habVoted:' + roundId;
  }

  function sumTally(tally) {
    var total = 0;
    Object.keys(tally || {}).forEach(function (k) { total += (tally[k] || 0); });
    return total;
  }

  function titleFor(r) {
    return Shared.hasStaticEn(r, 'title') ? Shared.localizedText(r, 'title') : (r.title || I18N.t('untitled_fallback'));
  }

  function dateLabel(r) {
    if (!r.date) return '';
    var parts = r.date.split('-');
    return parts[0] + '.' + parts[1] + '.' + parts[2];
  }

  function daysUntil(dateStr) {
    var a = new Date(todayKST() + 'T00:00:00+09:00');
    var b = new Date(dateStr + 'T00:00:00+09:00');
    return Math.round((b - a) / 86400000);
  }

  function deadlineDateLabel(dateStr) {
    if (I18N.getLang() === 'en') {
      var d = new Date(dateStr + 'T00:00:00+09:00');
      return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    }
    var parts = dateStr.split('-');
    var mm = parseInt(parts[1], 10);
    var dd = parseInt(parts[2], 10);
    return MONTH_NAMES_KO[mm - 1] + ' ' + dd + '일';
  }

  function rankLabel(n) {
    return I18N.getLang() === 'en' ? ('#' + n) : (n + I18N.t('hall_rank_suffix'));
  }

  // Both return ready-to-insert HTML (dynamic text already escaped inside) -
  // built procedurally per language, rather than via empty-string i18n
  // suffix/prefix keys, since I18N.t() falls back to the Korean string
  // whenever the current language's value is falsy/empty.
  function deadlineText(round) {
    var ddayLabel = 'D-' + Math.max(daysUntil(round.vote_end), 0);
    var base = Shared.escapeHtml(I18N.t('vote_deadline_label')) +
      ' <span class="dday">' + Shared.escapeHtml(ddayLabel) + '</span> · ' +
      Shared.escapeHtml(deadlineDateLabel(round.vote_end));
    return I18N.getLang() === 'en' ? base : (base + Shared.escapeHtml(I18N.t('vote_deadline_until')));
  }

  function participationText(totalParticipants) {
    var n = totalParticipants.toLocaleString();
    return I18N.getLang() === 'en'
      ? (n + Shared.escapeHtml(I18N.t('vote_participation_suffix')))
      : (Shared.escapeHtml(I18N.t('vote_participation_prefix')) + n + Shared.escapeHtml(I18N.t('vote_participation_suffix')));
  }

  // KO and EN order "votes earned / total / percent" differently, so this
  // is built per-language rather than via concatenated i18n suffix keys.
  function winnerVotesLineText(winnerVotes, total, pct) {
    var wv = winnerVotes.toLocaleString();
    var t = total.toLocaleString();
    return I18N.getLang() === 'en'
      ? (wv + ' votes · ' + pct + '% of ' + t + ' total')
      : (wv + '표 획득 · 전체 ' + t + '표 중 ' + pct + '%');
  }

  Promise.all([
    fetch('monthly-vote.json').then(function (r) { return r.json(); }),
    Shared.loadData(),
  ])
    .then(function (results) {
      var voteData = results[0];
      var all = results[1];
      var ready = I18N.getLang() === 'en' ? Shared.ensureEnMerged(all) : Promise.resolve(all);
      return ready.then(function (merged) { return { voteData: voteData, all: merged }; });
    })
    .then(function (data) {
      state.rounds = data.voteData.rounds || [];
      data.all.forEach(function (r) { state.byId[r.page_id] = r; });
      state.active = findActiveRound(state.rounds);

      // Only yearly rounds are ever shown on this page (active or in the
      // archive), so only their tallies are worth fetching.
      var yearlyRounds = state.rounds.filter(isYearly);
      return Promise.all(yearlyRounds.map(function (r) {
        return fetch(VOTE_API_URL + '/tally?round=' + encodeURIComponent(r.id))
          .then(function (res) { return res.ok ? res.json() : {}; })
          .catch(function () { return {}; })
          .then(function (tally) { state.tallies[r.id] = tally; });
      }));
    })
    .then(function () {
      bindLangToggle();
      renderActive();
      renderArchive();
    })
    .catch(function (err) {
      activeSection.innerHTML = '<div class="poty-no-active">' + I18N.t('load_error_archive') + '</div>';
      console.error(err);
    });

  // ============ 투표 진행 중 섹션 ============

  function renderActive() {
    var round = state.active;
    if (!round) {
      activeSection.innerHTML =
        '<section class="poty-active"><div class="poty-no-active">' +
        Shared.escapeHtml(I18N.t('vote_no_active_title')) +
        '<p>' + Shared.escapeHtml(I18N.t('vote_no_active_desc')) + '</p>' +
        '</div></section>';
      return;
    }

    var candidateRecords = (round.candidates || [])
      .map(function (pid) { return state.byId[pid]; })
      .filter(Boolean);
    var tally = state.tallies[round.id] || {};
    var totalVotes = sumTally(tally);

    var headHTML =
      '<div class="poty-active-head">' +
      '<div class="poty-active-eyebrow"><span class="year">' + Shared.escapeHtml(round.target_year) + '</span>' +
      '<span class="label">' + Shared.escapeHtml(I18N.t('vote_active_label')) + '</span></div>' +
      '<div class="poty-countdown">' + deadlineText(round) + '</div></div>';

    var participationHTML = '<p class="poty-participation">' + participationText(totalVotes) + '</p>';

    var votedPageId = localStorage.getItem(votedKeyFor(round.id));
    var hasVoted = !!(votedPageId && state.byId[votedPageId]);

    var bodyHTML = hasVoted
      ? doneCardHTML(state.byId[votedPageId])
      : '<div id="wcStage" class="wc-wrap"></div>';

    var noteHTML = hasVoted ? '' : (
      '<div class="poty-note">💡 <span>' + Shared.escapeHtml(I18N.t('vote_hidden_tally_note')) + '</span></div>'
    );

    activeSection.innerHTML = '<section class="poty-active">' + headHTML + participationHTML + bodyHTML + noteHTML + '</section>';

    if (hasVoted) {
      bindReplayButton(round, candidateRecords);
    } else {
      playBracket(document.getElementById('wcStage'), candidateRecords, round, true);
    }
  }

  function doneCardHTML(record) {
    return (
      '<div class="poty-done">' +
      '<div class="check">✅</div>' +
      '<div class="eyebrow">' + Shared.escapeHtml(I18N.t('vote_done_eyebrow')) + '</div>' +
      '<div class="my-pick-label">' + Shared.escapeHtml(I18N.t('vote_done_mypick_label')) + '</div>' +
      '<div class="thumb">' + Shared.thumbHTML(record, 60) + '</div>' +
      '<div class="title">' + Shared.escapeHtml(titleFor(record)) + '</div>' +
      '<p class="msg">' + Shared.escapeHtml(I18N.t('vote_done_msg')) + '</p>' +
      '<button type="button" class="replay-btn" id="replayBtn">' + Shared.escapeHtml(I18N.t('vote_replay_btn')) + '</button>' +
      '</div>'
    );
  }

  function championLabelFor(round) {
    return round.target_year + I18N.t('vote_champion_label_prefix');
  }

  // submitOnComplete=false is the "다시 둘러보기" replay - plays for fun only,
  // the real vote (if any) stays exactly as first submitted.
  function playBracket(container, candidates, round, submitOnComplete) {
    WorldCup.start(container, candidates, {
      lang: I18N.getLang(),
      championLabel: championLabelFor(round),
      onComplete: function (champion) {
        if (submitOnComplete) submitVote(round.id, champion);
      },
    });
  }

  function bindReplayButton(round, candidates) {
    var btn = document.getElementById('replayBtn');
    if (!btn) return;
    btn.addEventListener('click', function () {
      var doneCard = btn.closest('.poty-done');
      var wrap = document.createElement('div');
      wrap.className = 'wc-wrap';
      wrap.id = 'wcStage';
      doneCard.replaceWith(wrap);
      playBracket(wrap, candidates, round, false);
    });
  }

  function submitVote(roundId, champion) {
    fetch(VOTE_API_URL + '/vote', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ round_id: roundId, page_id: champion.page_id }),
    })
      .then(function (r) { return r.json().then(function (body) { return { ok: r.ok, status: r.status, body: body }; }); })
      .then(function (res) {
        if (res.ok || res.status === 409) {
          // 409 (already voted) can happen on a double-submit race - either
          // way, from here on this browser should see itself as having voted.
          localStorage.setItem(votedKeyFor(roundId), champion.page_id);
          // Let WorldCup's own champion screen (crown + title) stay on
          // screen for a moment before swapping to the fuller "done" card.
          setTimeout(renderActive, 900);
          return;
        }
        showSubmitError();
      })
      .catch(function () { showSubmitError(); });
  }

  function showSubmitError() {
    var stage = document.getElementById('wcStage');
    if (!stage || !stage.parentNode) return;
    var note = document.createElement('div');
    note.className = 'poty-note';
    note.innerHTML = '⚠️ <span>' + Shared.escapeHtml(I18N.t('vote_error_generic')) + '</span>';
    stage.parentNode.insertBefore(note, stage.nextSibling);
  }

  // ============ 역대 올해의 조식 아카이브 ============

  function winnerBlockHTML(round) {
    var winnerRec = state.byId[round.winner];
    if (!winnerRec) return '';
    var tally = state.tallies[round.id] || {};
    var total = sumTally(tally);
    var winnerVotes = tally[round.winner] || 0;
    var pct = total > 0 ? Math.round((winnerVotes / total) * 100) : 0;

    var others = (round.candidates || [])
      .filter(function (pid) { return pid !== round.winner; })
      .map(function (pid) { return { pid: pid, votes: tally[pid] || 0 }; })
      .filter(function (row) { return state.byId[row.pid]; })
      .sort(function (a, b) { return b.votes - a.votes; });

    var winnerHTML =
      '<a class="poty-winner" href="' + Shared.escapeHtml(Shared.recipeUrl(winnerRec)) + '">' +
      '<div class="poty-winner-media">' + Shared.thumbHTML(winnerRec, 60) +
      '<span class="year-badge">' + Shared.escapeHtml(round.target_year) + '</span></div>' +
      '<div class="poty-winner-info">' +
      '<span class="eyebrow">🏆 ' + Shared.escapeHtml(round.target_year) + Shared.escapeHtml(I18N.t('hall_winner_eyebrow_suffix')) + '</span>' +
      '<span class="title">' + Shared.escapeHtml(titleFor(winnerRec)) + '</span>' +
      '<span class="votes">' + winnerVotesLineText(winnerVotes, total, pct) + '</span>' +
      '<span class="meta">' + Shared.escapeHtml(dateLabel(winnerRec)) + '</span>' +
      '</div></a>';

    var restHeadingHTML = others.length
      ? '<div class="poty-rest-heading">' + Shared.escapeHtml(I18N.t('hall_rest_heading_prefix')) + others.length +
        Shared.escapeHtml(I18N.t('hall_rest_heading_suffix')) + '</div>'
      : '';

    var restGridHTML = others.map(function (row, i) {
      var r = state.byId[row.pid];
      var pct2 = total > 0 ? Math.round((row.votes / total) * 100) : 0;
      return (
        '<a class="poty-rest-item" href="' + Shared.escapeHtml(Shared.recipeUrl(r)) + '">' +
        '<span class="rank">' + Shared.escapeHtml(rankLabel(i + 2)) + '</span>' +
        Shared.thumbHTML(r, 30) +
        '<span class="title">' + Shared.escapeHtml(titleFor(r)) + '</span>' +
        '<span class="votes">' + row.votes.toLocaleString() + ' · ' + pct2 + '%</span>' +
        '</a>'
      );
    }).join('');

    return (
      '<div class="poty-year-block">' + winnerHTML + restHeadingHTML +
      (restGridHTML ? '<div class="poty-rest-grid">' + restGridHTML + '</div>' : '') +
      '</div>'
    );
  }

  function renderArchive() {
    var finished = state.rounds
      .filter(function (r) { return isYearly(r) && r.winner; })
      .sort(function (a, b) { return b.id.localeCompare(a.id); });

    if (!finished.length) {
      archiveContent.innerHTML =
        '<div class="poty-archive-empty"><div class="big">' + Shared.escapeHtml(I18N.t('hall_archive_empty_title')) + '</div>' +
        '<p>' + Shared.escapeHtml(I18N.t('hall_archive_empty_desc')) + '</p></div>';
      return;
    }
    archiveContent.innerHTML = finished.map(winnerBlockHTML).join('');
  }

  function bindLangToggle() {
    if (!langToggle) return;
    var lang = I18N.getLang();
    Array.prototype.forEach.call(langToggle.querySelectorAll('button'), function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-lang') === lang);
      btn.addEventListener('click', function () {
        var newLang = btn.getAttribute('data-lang');
        I18N.setLang(newLang);
        Array.prototype.forEach.call(langToggle.querySelectorAll('button'), function (b) {
          b.classList.toggle('active', b === btn);
        });
        I18N.applyStaticI18n();
        location.reload();
      });
    });
  }
})();

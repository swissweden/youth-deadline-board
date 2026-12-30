(function () {
  'use strict';

  const DATA_URL = 'data/programs.json';
  const TIME_ZONE = 'Asia/Seoul';
  const URGENT_DAYS = 3;
  const DAY_MS = 24 * 60 * 60 * 1000;
  const REFRESH_MS = 60 * 1000;
  const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

  const state = {
    programs: [],
    category: '전체',
    showClosed: false,
    loaded: false,
  };

  const els = {
    summary: document.getElementById('summary'),
    resultCount: document.getElementById('result-count'),
    notice: document.getElementById('notice'),
    board: document.getElementById('board'),
    showClosed: document.getElementById('show-closed'),
    filterButtons: Array.from(document.querySelectorAll('.filter-btn')),
  };

  const dateFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });

  const timeFormatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });

  function kstDateString(date) {
    return dateFormatter.format(date); // YYYY-MM-DD
  }

  function kstTimeString(date) {
    return timeFormatter.format(date); // HH:mm
  }

  function formatDateTime(date) {
    return kstDateString(date) + ' ' + kstTimeString(date);
  }

  function formatToday(date) {
    const parts = kstDateString(date).split('-').map(Number);
    const weekday = WEEKDAYS[new Date(Date.UTC(parts[0], parts[1] - 1, parts[2])).getUTCDay()];
    return kstDateString(date) + ' (' + weekday + ')';
  }

  function dayNumber(date) {
    const parts = kstDateString(date).split('-').map(Number);
    return Math.floor(Date.UTC(parts[0], parts[1] - 1, parts[2]) / DAY_MS);
  }

  function daysBetween(from, to) {
    return dayNumber(to) - dayNumber(from);
  }

  function parseDate(value) {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  function isValidProgram(item) {
    return Boolean(
      item &&
        typeof item.title === 'string' &&
        typeof item.deadline === 'string' &&
        parseDate(item.deadline)
    );
  }

  // kind : closed | upcoming | urgent | open
  // group : 0 = 접수 중(임박 포함), 1 = 접수 예정, 2 = 마감
  function getStatus(program, now) {
    const deadline = parseDate(program.deadline);
    const openAt = parseDate(program.openAt);
    const nowMs = now.getTime();

    if (nowMs >= deadline.getTime()) {
      return { kind: 'closed', group: 2 };
    }

    if (openAt && openAt.getTime() > nowMs) {
      const dday = Math.max(0, daysBetween(now, openAt));
      return {
        kind: 'upcoming',
        group: 1,
        label: dday === 0 ? '오픈 D-Day' : '오픈 D-' + dday,
      };
    }

    const dday = Math.max(0, daysBetween(now, deadline));
    const label = dday === 0 ? 'D-Day' : 'D-' + dday;

    if (dday <= URGENT_DAYS) {
      return { kind: 'urgent', group: 0, label: label };
    }
    return { kind: 'open', group: 0, label: label };
  }

  function compareByUrgency(a, b, now) {
    const statusA = getStatus(a, now);
    const statusB = getStatus(b, now);

    if (statusA.group !== statusB.group) {
      return statusA.group - statusB.group;
    }

    if (statusA.group === 1) {
      const openA = parseDate(a.openAt);
      const openB = parseDate(b.openAt);
      if (openA && openB && openA.getTime() !== openB.getTime()) {
        return openA.getTime() - openB.getTime();
      }
    }

    const deadlineA = parseDate(a.deadline).getTime();
    const deadlineB = parseDate(b.deadline).getTime();

    // 마감 공고는 최근에 끝난 순으로, 나머지는 마감이 가까운 순으로
    return statusA.group === 2 ? deadlineB - deadlineA : deadlineA - deadlineB;
  }

  function createBadge(text, className) {
    const span = document.createElement('span');
    span.className = 'badge ' + className;
    span.textContent = text;
    return span;
  }

  function createMetaRow(label, date) {
    const row = document.createElement('span');
    row.className = 'meta-item';

    const strong = document.createElement('strong');
    strong.textContent = label;

    const time = document.createElement('time');
    time.dateTime = date.toISOString();
    time.textContent = formatDateTime(date);

    row.appendChild(strong);
    row.appendChild(document.createTextNode(' : '));
    row.appendChild(time);
    return row;
  }

  function createCard(program, status) {
    const card = document.createElement('li');
    card.className = 'card' + (status.kind === 'closed' ? ' is-closed' : '');

    const top = document.createElement('div');
    top.className = 'card-top';

    const orgWrap = document.createElement('div');
    orgWrap.className = 'org-wrap';

    if (program.category) {
      const category = document.createElement('span');
      category.className = 'category';
      category.textContent = program.category;
      orgWrap.appendChild(category);
    }

    const org = document.createElement('span');
    org.className = 'org';
    org.textContent = program.org || '';
    orgWrap.appendChild(org);

    const badges = document.createElement('div');
    badges.className = 'badges';

    if (status.kind === 'upcoming') {
      badges.appendChild(createBadge('접수 예정', 'badge-upcoming'));
      badges.appendChild(createBadge(status.label, 'badge-upcoming'));
    } else if (status.kind === 'closed') {
      badges.appendChild(createBadge('마감', 'badge-closed'));
    } else if (status.kind === 'urgent') {
      badges.appendChild(createBadge(status.label, 'badge-urgent'));
    } else {
      badges.appendChild(createBadge(status.label, 'badge-open'));
    }

    top.appendChild(orgWrap);
    top.appendChild(badges);

    const title = document.createElement('h2');
    title.textContent = program.title;

    const summary = document.createElement('p');
    summary.className = 'card-summary';
    summary.textContent = program.summary || '';

    const meta = document.createElement('div');
    meta.className = 'card-meta';

    const openAt = parseDate(program.openAt);
    if (openAt) {
      meta.appendChild(createMetaRow('접수 시작', openAt));
    }
    meta.appendChild(createMetaRow('마감', parseDate(program.deadline)));

    const footer = document.createElement('div');
    footer.className = 'card-footer';

    const link = document.createElement('a');
    link.className = 'link-btn';
    link.href = program.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = '공고 보기';
    link.setAttribute('aria-label', program.title + ' 공고 보기 (새 창)');
    footer.appendChild(link);

    card.appendChild(top);
    card.appendChild(title);
    card.appendChild(summary);
    card.appendChild(meta);
    card.appendChild(footer);
    return card;
  }

  function renderSummary(now) {
    const counts = { open: 0, urgent: 0, upcoming: 0, closed: 0 };

    state.programs.forEach(function (program) {
      const status = getStatus(program, now);
      if (status.kind === 'closed') counts.closed += 1;
      else if (status.kind === 'upcoming') counts.upcoming += 1;
      else if (status.kind === 'urgent') counts.urgent += 1;
      else counts.open += 1;
    });

    els.summary.textContent =
      formatToday(now) +
      ' 기준 · 진행 중 ' +
      (counts.open + counts.urgent) +
      '건 · 마감 임박 ' +
      counts.urgent +
      '건 · 접수 예정 ' +
      counts.upcoming +
      '건 · 마감 ' +
      counts.closed +
      '건';
  }

  function render() {
    if (!state.loaded) return;

    const now = new Date();
    renderSummary(now);

    const visible = state.programs
      .map(function (program) {
        return { program: program, status: getStatus(program, now) };
      })
      .filter(function (entry) {
        if (state.category !== '전체' && entry.program.category !== state.category) {
          return false;
        }
        if (!state.showClosed && entry.status.kind === 'closed') {
          return false;
        }
        return true;
      })
      .sort(function (a, b) {
        return compareByUrgency(a.program, b.program, now);
      });

    els.board.textContent = '';

    if (visible.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'empty';
      empty.textContent = '조건에 맞는 공고가 없습니다.';
      els.board.appendChild(empty);
    } else {
      visible.forEach(function (entry) {
        els.board.appendChild(createCard(entry.program, entry.status));
      });
    }

    els.resultCount.textContent = '공고 ' + visible.length + '건 표시 · 마감 임박순';
  }

  function showNotice(message) {
    els.notice.textContent = message;
    els.notice.hidden = false;
  }

  function bindEvents() {
    els.filterButtons.forEach(function (button) {
      button.addEventListener('click', function () {
        state.category = button.dataset.category || '전체';
        els.filterButtons.forEach(function (other) {
          const isActive = other === button;
          other.classList.toggle('is-active', isActive);
          other.setAttribute('aria-pressed', String(isActive));
        });
        render();
      });
    });

    els.showClosed.addEventListener('change', function () {
      state.showClosed = els.showClosed.checked;
      render();
    });
  }

  function loadPrograms() {
    return fetch(DATA_URL, { cache: 'no-store' })
      .then(function (response) {
        if (!response.ok) {
          throw new Error('HTTP ' + response.status);
        }
        return response.json();
      })
      .then(function (data) {
        if (!Array.isArray(data)) {
          throw new Error('Unexpected data format');
        }
        return data.filter(isValidProgram);
      });
  }

  function init() {
    bindEvents();

    loadPrograms()
      .then(function (programs) {
        state.programs = programs;
        state.loaded = true;
        els.notice.hidden = true;
        render();
        window.setInterval(render, REFRESH_MS);
      })
      .catch(function (error) {
        state.loaded = false;
        els.summary.textContent = formatToday(new Date()) + ' 기준';
        els.resultCount.textContent = '';
        els.board.textContent = '';

        if (window.location.protocol === 'file:') {
          showNotice(
            '공고 데이터를 불러오지 못했습니다. 로컬에서는 서버(예 : python3 -m http.server)로 열어 주세요.'
          );
        } else {
          showNotice('공고 데이터를 불러오지 못했습니다. 잠시 후 페이지를 새로고침해 주세요.');
        }
        if (window.console && console.error) {
          console.error(error);
        }
      });
  }

  init();
})();

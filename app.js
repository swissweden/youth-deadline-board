(function () {
  'use strict';

  const DATA_URL = 'data/programs.json';
  const TIME_ZONE = 'Asia/Seoul';
  const URGENT_DAYS = 3;
  const DAY_MS = 24 * 60 * 60 * 1000;
  const REFRESH_MS = 60 * 1000;
  const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
  const BOOKMARK_KEY = 'youth-deadline-board:bookmarks';
  const SORT_LABELS = { deadline: '마감 임박순', org: '기관명순' };

  const state = {
    programs: [],
    category: '전체',
    search: '',
    bookmarksOnly: false,
    excludeClosed: true,
    sort: 'deadline',
    bookmarks: new Set(),
    loaded: false,
  };

  const els = {
    summary: document.getElementById('summary'),
    resultCount: document.getElementById('result-count'),
    notice: document.getElementById('notice'),
    board: document.getElementById('board'),
    searchInput: document.getElementById('search-input'),
    searchClear: document.getElementById('search-clear'),
    sortSelect: document.getElementById('sort-select'),
    bookmarksOnly: document.getElementById('bookmarks-only'),
    excludeClosed: document.getElementById('exclude-closed'),
    bookmarkCount: document.getElementById('bookmark-count'),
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

  function programKey(program) {
    return String(program.id || program.url || program.title || '');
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

  function compareByOrg(a, b, now) {
    const orgA = String(a.org || '').trim();
    const orgB = String(b.org || '').trim();
    const byOrg = orgA.localeCompare(orgB, 'ko');
    if (byOrg !== 0) return byOrg;

    const titleA = String(a.title || '');
    const titleB = String(b.title || '');
    const byTitle = titleA.localeCompare(titleB, 'ko');
    if (byTitle !== 0) return byTitle;

    return compareByUrgency(a, b, now);
  }

  // 검색 : 제목·기관명·요약에서 대소문자 무시 부분 일치. 여러 단어는 모두 포함해야 한다.
  function matchesSearch(program, query) {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length === 0) return true;

    const haystack = [program.title, program.org, program.summary]
      .filter(function (value) {
        return typeof value === 'string';
      })
      .join(' ')
      .toLowerCase();

    return terms.every(function (term) {
      return haystack.indexOf(term) !== -1;
    });
  }

  function loadBookmarks() {
    try {
      const raw = window.localStorage.getItem(BOOKMARK_KEY);
      if (!raw) return new Set();
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return new Set();
      return new Set(
        parsed.filter(function (id) {
          return typeof id === 'string' && id.length > 0;
        })
      );
    } catch (error) {
      return new Set();
    }
  }

  function saveBookmarks() {
    try {
      window.localStorage.setItem(BOOKMARK_KEY, JSON.stringify(Array.from(state.bookmarks)));
    } catch (error) {
      // 저장소를 쓸 수 없으면(시크릿 모드, 용량 초과 등) 이번 화면에서만 유지한다.
    }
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

  function updateBookmarkButton(button, isBookmarked) {
    button.setAttribute('aria-pressed', String(isBookmarked));
    const icon = button.querySelector('.bookmark-icon');
    if (icon) {
      icon.textContent = isBookmarked ? '★' : '☆';
    }
  }

  function createBookmarkButton(program, key) {
    const isBookmarked = state.bookmarks.has(key);

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'bookmark-btn';
    button.setAttribute('data-program-id', key);
    button.setAttribute('data-testid', 'bookmark-btn');
    button.setAttribute('aria-label', program.title + ' 북마크');
    button.setAttribute('aria-pressed', String(isBookmarked));

    const icon = document.createElement('span');
    icon.className = 'bookmark-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = isBookmarked ? '★' : '☆';

    const label = document.createElement('span');
    label.className = 'bookmark-label';
    label.textContent = '북마크';

    button.appendChild(icon);
    button.appendChild(label);

    button.addEventListener('click', function () {
      toggleBookmark(program, button);
    });

    return button;
  }

  function toggleBookmark(program, button) {
    const key = programKey(program);

    if (state.bookmarks.has(key)) {
      state.bookmarks.delete(key);
    } else {
      state.bookmarks.add(key);
    }
    saveBookmarks();
    updateBookmarkButton(button, state.bookmarks.has(key));
    renderBookmarkCount();

    // 북마크만 보기 중에는 해제한 카드를 목록에서 빼야 한다.
    if (state.bookmarksOnly) {
      render();
    }
  }

  function createCard(program, status) {
    const key = programKey(program);
    const card = document.createElement('li');
    card.className = 'card' + (status.kind === 'closed' ? ' is-closed' : '');
    card.setAttribute('data-program-id', key);
    card.setAttribute('data-testid', 'card');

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
    title.setAttribute('data-testid', 'card-title');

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
    footer.appendChild(createBookmarkButton(program, key));

    card.appendChild(top);
    card.appendChild(title);
    card.appendChild(summary);
    card.appendChild(meta);
    card.appendChild(footer);
    return card;
  }

  function createEmptyState() {
    const empty = document.createElement('li');
    empty.className = 'empty';
    empty.setAttribute('data-testid', 'empty-state');

    const text = document.createElement('p');
    text.className = 'empty-text';
    text.textContent = '조건에 맞는 공고가 없어요.';

    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'reset-btn';
    reset.id = 'filter-reset';
    reset.setAttribute('data-testid', 'filter-reset');
    reset.textContent = '필터 초기화';
    reset.addEventListener('click', resetFilters);

    empty.appendChild(text);
    empty.appendChild(reset);
    return empty;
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

  function updateSearchClear() {
    if (!els.searchClear) return;
    els.searchClear.hidden = state.search.length === 0;
  }

  function renderBookmarkCount() {
    if (!els.bookmarkCount) return;
    els.bookmarkCount.textContent = '북마크 (' + state.bookmarks.size + ')';
  }

  function render() {
    if (!state.loaded) return;

    const now = new Date();
    renderSummary(now);

    const query = state.search.trim();

    const visible = state.programs
      .map(function (program) {
        return { program: program, status: getStatus(program, now) };
      })
      .filter(function (entry) {
        const program = entry.program;
        if (state.category !== '전체' && program.category !== state.category) {
          return false;
        }
        if (state.excludeClosed && entry.status.kind === 'closed') {
          return false;
        }
        if (state.bookmarksOnly && !state.bookmarks.has(programKey(program))) {
          return false;
        }
        if (query && !matchesSearch(program, query)) {
          return false;
        }
        return true;
      });

    if (state.sort === 'org') {
      visible.sort(function (a, b) {
        return compareByOrg(a.program, b.program, now);
      });
    } else {
      visible.sort(function (a, b) {
        return compareByUrgency(a.program, b.program, now);
      });
    }

    // 1분 자동 갱신 때 북마크 버튼에 있던 키보드 포커스를 다시 잡아 준다.
    let focusedKey = null;
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    if (
      active &&
      typeof active.getAttribute === 'function' &&
      active.classList &&
      typeof active.classList.contains === 'function' &&
      active.classList.contains('bookmark-btn')
    ) {
      focusedKey = active.getAttribute('data-program-id');
    }

    els.board.textContent = '';

    if (visible.length === 0) {
      els.board.appendChild(createEmptyState());
    } else {
      visible.forEach(function (entry) {
        els.board.appendChild(createCard(entry.program, entry.status));
      });
    }

    if (focusedKey) {
      const buttons = els.board.querySelectorAll('.bookmark-btn');
      for (let i = 0; i < buttons.length; i += 1) {
        if (buttons[i].getAttribute('data-program-id') === focusedKey) {
          buttons[i].focus();
          break;
        }
      }
    }

    const sortLabel = SORT_LABELS[state.sort] || SORT_LABELS.deadline;
    els.resultCount.textContent = '공고 ' + visible.length + '건 표시 · ' + sortLabel;
    renderBookmarkCount();
    updateSearchClear();
  }

  function syncFilterButtons() {
    els.filterButtons.forEach(function (button) {
      const isActive = (button.dataset.category || '전체') === state.category;
      button.classList.toggle('is-active', isActive);
      button.setAttribute('aria-pressed', String(isActive));
    });
  }

  function syncControls() {
    syncFilterButtons();
    if (els.searchInput) els.searchInput.value = state.search;
    if (els.sortSelect) els.sortSelect.value = state.sort;
    if (els.bookmarksOnly) els.bookmarksOnly.checked = state.bookmarksOnly;
    if (els.excludeClosed) els.excludeClosed.checked = state.excludeClosed;
    updateSearchClear();
  }

  function resetFilters() {
    state.category = '전체';
    state.search = '';
    state.bookmarksOnly = false;
    state.excludeClosed = true;
    syncControls();
    render();
    if (els.searchInput && typeof els.searchInput.focus === 'function') {
      els.searchInput.focus();
    }
  }

  function showNotice(message) {
    els.notice.textContent = message;
    els.notice.hidden = false;
  }

  function bindEvents() {
    els.filterButtons.forEach(function (button) {
      button.addEventListener('click', function () {
        state.category = button.dataset.category || '전체';
        syncFilterButtons();
        render();
      });
    });

    if (els.searchInput) {
      els.searchInput.addEventListener('input', function () {
        state.search = els.searchInput.value;
        updateSearchClear();
        render();
      });

      els.searchInput.addEventListener('keydown', function (event) {
        if (event.key === 'Escape' && state.search) {
          event.preventDefault();
          state.search = '';
          els.searchInput.value = '';
          updateSearchClear();
          render();
        }
      });
    }

    if (els.searchClear) {
      els.searchClear.addEventListener('click', function () {
        state.search = '';
        if (els.searchInput) {
          els.searchInput.value = '';
          if (typeof els.searchInput.focus === 'function') els.searchInput.focus();
        }
        updateSearchClear();
        render();
      });
    }

    if (els.sortSelect) {
      els.sortSelect.addEventListener('change', function () {
        state.sort = els.sortSelect.value === 'org' ? 'org' : 'deadline';
        render();
      });
    }

    if (els.bookmarksOnly) {
      els.bookmarksOnly.addEventListener('change', function () {
        state.bookmarksOnly = els.bookmarksOnly.checked;
        render();
      });
    }

    if (els.excludeClosed) {
      els.excludeClosed.addEventListener('change', function () {
        state.excludeClosed = els.excludeClosed.checked;
        render();
      });
    }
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
    state.bookmarks = loadBookmarks();
    syncControls();
    renderBookmarkCount();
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

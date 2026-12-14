/**
 * 예약 상세 캘린더 "루시앤폴-돌스냅 예약" (Google Apps Script)
 *
 * reservation-setup.gs와 같은 Apps Script 프로젝트에 파일로 추가한다(전역 함수를 함께 쓴다).
 * 공개 달력("루시앤폴스냅 촬영 일정", 고객 정보 없음)과 달리 이 캘린더는 lucynpaulsnap 계정만 보는 업무용이라
 * 아기 이름·연락처 같은 예약 내용을 모두 메모에 넣는다. 공유하지 않는다.
 *
 * 옮기는 시트 두 개:
 *   1. 신청서 응답 시트 "루시앤폴스냅 예약 접수" (스크립트 속성 SHEET_ID)
 *   2. 직접 적어 온 예약 장부 "루시앤폴 촬영예약 2025-2026" (스크립트 속성 LEDGER_SHEET_ID)
 *
 * 일정: 촬영 날짜 + 촬영 시작 시간(행사 1시간 전)부터 3시간. 제목 "[행사 시작 시간] 촬영 장소 - 아기 이름 - 상품".
 * 시간을 읽지 못하면 종일 일정으로 만들고 제목에 [시간 미정]을 쓴다.
 * 입금 전(접수) 예약도 넣는다.
 *
 * 시트에서 바뀌면:
 *   - 촬영 날짜·행사 시작 시간·장소·상품이 바뀌면 일정은 처음 날짜·시간·제목에 그대로 두고 제목 앞에 [변경]만 붙인다.
 *     무엇이 바뀌었는지는 메모 맨 아래 "변경 이력"에 "이전 → 새"로 남고, 메모의 항목은 시트의 지금 내용을 따른다.
 *   - 그 밖의 칸(예약금 입금일, 연락처, 요청 사항 등)이 바뀌면 메모만 고친다.
 *   - 상태를 "취소"로 바꾸면 일정은 지우지 않고 제목 앞에 [취소]를 붙인다. 취소를 풀면 [취소]도 빠진다.
 * 일정 ID는 각 시트의 "캘린더 일정 ID" 열(숨김)에 적는다. 캘린더에서 일정을 직접 지우면 다시 만들지 않는다.
 * 다시 만들고 싶으면 그 행의 "캘린더 일정 ID" 칸을 비운다.
 *
 * 처음 한 번 setupDetailCalendar()를 실행한다. 이후에는 10분마다, 그리고 신청서가 들어올 때 syncDetailCalendar()가 돈다.
 * 시험이 끝나 일정을 모두 지우려면 clearDetailCalendar()를 실행한다.
 */

const DETAIL = {
  calendarName: '루시앤폴-돌스냅 예약',
  calendarColor: '#A88B6A',
  ledgerName: '루시앤폴 촬영예약 2025-2026',
  idHeader: '캘린더 일정 ID',
  statusHeader: '상태',
  hours: 3,
  syncMinutes: 10,
  // 한 번 실행에 쓰는 최대 시간. 트리거 하루 사용량과 6분 제한을 넘지 않게 남은 일은 다음 실행으로 넘긴다.
  budgetMs: 4.5 * 60 * 1000,
};

// 메모에 넣는 항목과 시트별 열 이름(앞에 있는 이름부터 찾는다).
const DETAIL_FIELDS = [
  { label: '아기 이름', headers: ['아기 이름', '주인공이름'] },
  { label: '예약자 성함', headers: ['예약자 성함', '예약자성함'] },
  { label: '연락처', headers: ['연락처'] },
  { label: '촬영 장소', headers: ['촬영 장소', '행사장소'] },
  { label: '예약금 입금일', headers: ['예약금 입금일', '예약금입금일'] },
  { label: '촬영 날짜', headers: ['촬영 날짜', '일자'] },
  { label: '행사 시작 시간', headers: [EVENT_TIME_ITEM, LEGACY_TIME_ITEM, '행사시간'] },
  { label: '상품', headers: ['상품', '상품타입'] },
  { label: '할인·추가 신청', headers: ['추가 신청', '할인이벤트 신청'] },
  { label: '메일 주소', headers: ['메일 주소', '이메일 주소', '메일주소'] },
  { label: '배송 주소', headers: ['배송 주소', '배송주소'] },
  { label: '요청 사항', headers: ['요청 사항', '기타요청사항'] },
];

function setupDetailCalendar() {
  const props = PropertiesService.getScriptProperties();
  detailCalendar_();
  if (!props.getProperty('LEDGER_SHEET_ID')) {
    const files = DriveApp.getFilesByName(DETAIL.ledgerName);
    if (files.hasNext()) props.setProperty('LEDGER_SHEET_ID', files.next().getId());
    else Logger.log('장부 시트 "' + DETAIL.ledgerName + '"를 찾지 못했습니다. 신청서 응답만 옮깁니다.');
  }
  detailSources_().forEach((src) => ensureDetailColumns_(src.sheet, src.needsStatus));

  const exists = ScriptApp.getProjectTriggers().some((t) => t.getHandlerFunction() === 'syncDetailCalendar');
  if (!exists) ScriptApp.newTrigger('syncDetailCalendar').timeBased().everyMinutes(DETAIL.syncMinutes).create();
  syncDetailCalendar();
}

// 캘린더를 찾거나 만든다. 캘린더 목록에 체크된 채로 보이게 한다.
function detailCalendar_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('DETAIL_CALENDAR_ID');
  let cal = id ? CalendarApp.getCalendarById(id) : null;
  if (!cal) {
    cal = CalendarApp.createCalendar(DETAIL.calendarName, {
      timeZone: TZ,
      summary: '루시앤폴스냅 예약 상세 (업무용, 공유하지 않음). 예약 시트에서 자동으로 만들어집니다.',
      color: DETAIL.calendarColor,
      selected: true,
      hidden: false,
    });
    props.setProperty('DETAIL_CALENDAR_ID', cal.getId());
  }
  if (cal.isHidden()) cal.setHidden(false);
  if (!cal.isSelected()) cal.setSelected(true);
  return cal;
}

function detailSources_() {
  const props = PropertiesService.getScriptProperties();
  const sources = [{ name: '신청서', sheet: responseSheet_(), needsStatus: false }];
  const ledgerId = props.getProperty('LEDGER_SHEET_ID');
  if (ledgerId) sources.push({ name: '장부', sheet: SpreadsheetApp.openById(ledgerId).getSheets()[0], needsStatus: true });
  return sources;
}

// "캘린더 일정 ID" 열(숨김)과, 장부에는 "상태" 열을 마지막 제목 오른쪽에 붙인다.
function ensureDetailColumns_(sheet, needsStatus) {
  const want = needsStatus ? [DETAIL.statusHeader, DETAIL.idHeader] : [DETAIL.idHeader];
  want.forEach((title) => {
    const headers = detailHeaders_(sheet);
    if (headers.indexOf(title) >= 0) return;
    const col = headers.length + 1;
    if (col > sheet.getMaxColumns()) sheet.insertColumnAfter(sheet.getMaxColumns());
    sheet.getRange(1, col).setValue(title).setFontWeight('bold');
    if (title === DETAIL.statusHeader) {
      const rule = SpreadsheetApp.newDataValidation().requireValueInList(STATUS, true).setAllowInvalid(true).build();
      sheet.getRange(2, col, sheet.getMaxRows() - 1, 1).setDataValidation(rule);
    }
    if (title === DETAIL.idHeader) sheet.hideColumns(col);
  });
}

// 장부 시트에 "연락처"(예약자성함 오른쪽)와 "배송주소"(메일주소 오른쪽) 열을 넣는다. 여러 번 실행해도 한 번만 생긴다.
// 신청서에는 addContactQuestions()로 "메일 주소"·"배송 주소" 질문을 넣고, 응답 시트에는 열이 자동으로 생긴다.
function addLedgerContactColumns() {
  const id = PropertiesService.getScriptProperties().getProperty('LEDGER_SHEET_ID');
  if (!id) throw new Error('스크립트 속성 LEDGER_SHEET_ID가 없습니다. setupDetailCalendar()를 먼저 실행하세요.');
  const sheet = SpreadsheetApp.openById(id).getSheets()[0];
  [['연락처', '예약자성함'], ['배송주소', '메일주소']].forEach(([title, after]) => {
    const headers = detailHeaders_(sheet);
    if (headers.indexOf(title) >= 0) return Logger.log(title + ' 이미 있음');
    const col = headers.indexOf(after) + 1;
    if (col < 1) return Logger.log(after + ' 열이 없어 ' + title + '을 넣지 못했습니다.');
    sheet.insertColumnAfter(col);
    sheet.getRange(1, col + 1).setValue(title);
    Logger.log(title + ' 열 추가 (' + after + ' 오른쪽)');
  });
}

// 1행에서 마지막으로 글자가 있는 칸까지의 제목.
function detailHeaders_(sheet) {
  const row = sheet.getRange(1, 1, 1, sheet.getMaxColumns()).getDisplayValues()[0];
  let last = row.length;
  while (last > 0 && String(row[last - 1]).trim() === '') last--;
  return row.slice(0, last).map((h) => String(h).trim());
}

function syncDetailCalendar() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const started = Date.now();
    // 신청서 응답 시트의 촬영 시작 시간·시간대·예약금 입금일 빈칸을 먼저 채운다(reservation-setup.gs).
    fillDerivedColumns_(responseSheet_());
    const cal = detailCalendar_();
    const events = {};
    cal.getEvents(new Date('2020-01-01T00:00:00+09:00'), new Date('2040-01-01T00:00:00+09:00'))
      .forEach((ev) => (events[ev.getId()] = ev));
    const stats = { created: 0, updated: 0, skipped: 0, pending: 0 };
    detailSources_().forEach((src) => syncDetailSheet_(src, cal, events, stats, started));
    Logger.log('새 일정 ' + stats.created + ', 고친 일정 ' + stats.updated + ', 날짜 없어 건너뜀 ' + stats.skipped
      + (stats.pending ? ', 시간이 모자라 다음에 할 행 ' + stats.pending : ''));
  } finally {
    lock.releaseLock();
  }
}

function syncDetailSheet_(src, cal, events, stats, started) {
  const sheet = src.sheet;
  const headers = detailHeaders_(sheet);
  const idCol = headers.indexOf(DETAIL.idHeader);
  if (idCol < 0 || sheet.getLastRow() < 2) return;
  const range = sheet.getRange(2, 1, sheet.getLastRow() - 1, headers.length);
  const values = range.getValues();
  const shown = range.getDisplayValues();
  for (let i = 0; i < values.length; i++) {
    if (Date.now() - started > DETAIL.budgetMs) {
      stats.pending += values.length - i;
      return;
    }
    const rec = detailRecord_(headers, values[i], shown[i], src.name);
    const id = String(values[i][idCol] || '').trim();
    if (!rec) {
      if (!id && shown[i].some((v) => String(v).trim() !== '')) stats.skipped++;
      continue;
    }
    if (!id) {
      const ev = createDetailEvent_(cal, rec);
      sheet.getRange(i + 2, idCol + 1).setValue(ev.getId());
      stats.created++;
      Utilities.sleep(200);
      continue;
    }
    const ev = events[id];
    if (ev && updateDetailEvent_(ev, rec)) stats.updated++;
  }
}

// 시트 한 행을 일정 내용으로 바꾼다. 촬영 날짜가 없으면 null.
function detailRecord_(headers, row, shown, sourceName) {
  const find = (names) => names.map((n) => headers.indexOf(n)).find((c) => c >= 0);
  // 같은 항목 열이 여럿이면(예전 "촬영 시작 시간"과 지금 "행사 시작 시간") 글자가 있는 첫 열을 쓴다.
  const text = (names) => names.map((n) => headers.indexOf(n)).filter((c) => c >= 0)
    .map((c) => String(shown[c]).trim()).find(String) || '';
  const dateCol = find(DETAIL_FIELDS[5].headers);
  const date = dateCol == null ? null : parseDetailDate_(row[dateCol], shown[dateCol]);
  if (!date) return null;

  const timeText = text(DETAIL_FIELDS[6].headers);
  const time = parseEventTime_(timeText);
  const fields = DETAIL_FIELDS.map((f) => {
    let v = text(f.headers);
    if (f.label === '촬영 날짜') v = date;
    // 예약금 입금일: 시트에 직접 적은 날짜가 있으면 그 날짜, 없으면 신청서 작성일. 둘 다 있으면 작성일을 괄호로 덧붙인다.
    if (f.label === '예약금 입금일') {
      const submitted = parseDetailDate_(null, text(['타임스탬프']));
      v = (v && parseDetailDate_(null, v)) || v;
      if (v && submitted && v !== submitted) v += ' (신청서 작성일 ' + submitted + ')';
      else if (!v && submitted) v = submitted + ' (신청서 작성일)';
    }
    if (f.label === '행사 시작 시간' && time && v !== formatTime_(time)) v = formatTime_(time) + (v ? ' (' + v + ')' : '');
    return [f.label, v];
  });
  const get = (label) => fields.find((f) => f[0] === label)[1];
  const status = text([DETAIL.statusHeader]);
  return {
    date: date,
    time: time,
    place: get('촬영 장소'),
    baby: get('아기 이름'),
    product: get('상품'),
    status: status,
    cancelled: status === '취소',
    fields: fields,
    source: sourceName,
  };
}

function parseDetailDate_(value, shown) {
  if (value instanceof Date && !isNaN(value)) return Utilities.formatDate(value, TZ, 'yyyy-MM-dd');
  const m = String(shown || value || '').match(/(\d{4})\D{1,3}(\d{1,2})\D{1,3}(\d{1,2})/);
  if (!m) return null;
  return m[1] + '-' + m[2].padStart(2, '0') + '-' + m[3].padStart(2, '0');
}

// "11:30", "오후 5:00:00", "12시", "11시 30분 ~ 13시", "12:00 ~ 2:00" 같은 글에서 시작 시간을 읽는다.
// 오전·오후 표시가 없고 1~7시면 오후로 본다(행사는 9시 이후에 시작한다).
function parseEventTime_(text) {
  const s = String(text || '');
  const m = s.match(/(오전|오후|AM|PM)?\s*(\d{1,2})\s*(?::\s*(\d{2})|시\s*(?:(\d{1,2})\s*분|(반))?)/i)
    || s.match(/^\s*(오전|오후|AM|PM)?\s*(\d{1,2})\s*$/i);
  if (!m) return null;
  let h = Number(m[2]);
  const min = m[3] ? Number(m[3]) : m[4] ? Number(m[4]) : m[5] ? 30 : 0;
  const ap = (m[1] || '').toUpperCase();
  if ((ap === '오후' || ap === 'PM') && h < 12) h += 12;
  if ((ap === '오전' || ap === 'AM') && h === 12) h = 0;
  if (!ap && h >= 1 && h <= 7) h += 12;
  if (h > 23 || min > 59) return null;
  return { h: h, m: min };
}

function formatTime_(t) {
  return String(t.h).padStart(2, '0') + ':' + String(t.m).padStart(2, '0');
}

function detailTitle_(rec, marks) {
  const base = '[' + (rec.time ? formatTime_(rec.time) : '시간 미정') + '] '
    + [rec.place || '장소 미정', rec.baby || '이름 미정', rec.product || '상품 미정'].join(' - ');
  return marks.map((m) => '[' + m + '] ').join('') + base;
}

// [변경] 여부를 가르는 핵심 내용. 예약금 입금일처럼 자주 채우는 칸은 넣지 않는다.
function detailKey_(rec) {
  return [rec.date, rec.time ? formatTime_(rec.time) : '', rec.place, rec.product].join(' | ');
}

function detailDescription_(rec, history) {
  const lines = rec.fields.map((f) => f[0] + ': ' + (f[1] || '-'));
  lines.push('', '상태: ' + (rec.status || '-') + ' · 출처: ' + rec.source + ' 시트');
  if (history) lines.push('', '변경 이력', history);
  return lines.join('\n');
}

function detailTimes_(rec) {
  if (!rec.time) return null;
  // 촬영은 행사 1시간 전에 시작한다(SHOOT_LEAD_HOURS). 제목의 [시간]은 행사 시작 시간 그대로.
  const start = new Date(new Date(rec.date + 'T' + formatTime_(rec.time) + ':00+09:00').getTime() - SHOOT_LEAD_HOURS * 3600 * 1000);
  return [start, new Date(start.getTime() + DETAIL.hours * 3600 * 1000)];
}

function createDetailEvent_(cal, rec) {
  const marks = rec.cancelled ? ['취소'] : [];
  const times = detailTimes_(rec);
  const opts = { description: detailDescription_(rec, '') };
  const title = detailTitle_(rec, marks);
  const ev = times ? cal.createEvent(title, times[0], times[1], opts)
    : cal.createAllDayEvent(title, new Date(rec.date + 'T00:00:00+09:00'), opts);
  ev.setTag('key', detailKey_(rec));
  ev.setTag('base', detailTitle_(rec, []));
  ev.setTag('lead', '1');
  ev.setTag('changed', '0');
  return ev;
}

// 시트 내용과 다르면 일정을 고친다. 고쳤으면 true.
// 날짜·시간·장소·상품이 바뀌어도 일정은 처음 날짜·시간·제목에 그대로 두고 제목 앞에 [변경]만 붙인다(사장님 결정).
// 무엇이 바뀌었는지는 메모 맨 아래 "변경 이력"에 "이전 → 새" 로 남긴다.
function updateDetailEvent_(ev, rec) {
  const key = detailKey_(rec);
  const oldKey = ev.getTag('key') || '';
  let changed = ev.getTag('changed') === '1';
  let history = ev.getTag('history') || '';
  const base = ev.getTag('base') || ev.getTitle().replace(/^(\[(취소|변경)\] )+/, '');
  let keyChanged = false;
  if (oldKey && oldKey !== key) {
    changed = true;
    keyChanged = true;
    const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
    history = (history ? history + '\n' : '') + today + ' ' + oldKey + ' → ' + key;
  }
  const marks = [];
  if (rec.cancelled) marks.push('취소');
  if (changed) marks.push('변경');
  const title = marks.map((m) => '[' + m + '] ').join('') + base;
  const desc = detailDescription_(rec, history);
  // 2026-12-15 이전에 만든 일정은 행사 시작 시간부터였다. 촬영 시작 시간(1시간 전)부터로 한 번 당긴다.
  // 시트 날짜가 바뀌어도 일정은 처음 자리에 두므로 지금 일정 시간을 기준으로 당긴다.
  let shifted = false;
  if (ev.getTag('lead') !== '1') {
    if (!ev.isAllDayEvent()) {
      const s = new Date(ev.getStartTime().getTime() - SHOOT_LEAD_HOURS * 3600 * 1000);
      ev.setTime(s, new Date(s.getTime() + DETAIL.hours * 3600 * 1000));
    }
    ev.setTag('lead', '1');
    shifted = true;
  }
  if (!keyChanged && !shifted && ev.getTitle() === title && ev.getDescription() === desc) return false;

  if (keyChanged) {
    ev.setTag('key', key);
    ev.setTag('changed', '1');
    ev.setTag('history', history);
  }
  if (!ev.getTag('base')) ev.setTag('base', base);
  if (ev.getTitle() !== title) ev.setTitle(title);
  if (ev.getDescription() !== desc) ev.setDescription(desc);
  return true;
}

// 시험이 끝났을 때: 이 캘린더의 일정을 모두 지우고 시트의 "캘린더 일정 ID" 칸을 비운다.
// 다음 동기화 때 시트 내용으로 다시 만들어지므로, 다시 만들지 않으려면 먼저 트리거를 지운다.
function clearDetailCalendar() {
  const cal = detailCalendar_();
  const events = cal.getEvents(new Date('2020-01-01T00:00:00+09:00'), new Date('2040-01-01T00:00:00+09:00'));
  events.forEach((ev, i) => {
    ev.deleteEvent();
    if (i % 20 === 19) Utilities.sleep(1000);
  });
  detailSources_().forEach((src) => {
    const headers = detailHeaders_(src.sheet);
    const col = headers.indexOf(DETAIL.idHeader);
    if (col >= 0 && src.sheet.getLastRow() > 1) src.sheet.getRange(2, col + 1, src.sheet.getLastRow() - 1, 1).clearContent();
  });
  Logger.log('일정 ' + events.length + '개 삭제, 일정 ID 칸 비움');
}

// 시간 읽기 확인용. 편집기에서 실행하면 로그에 결과가 나온다.
function testParseEventTime() {
  ['11:30', '오후 5:00:00', '오전 11:00:00', '12시', '18시', '11시 00분 ~ 13시 30분', '12:00 ~ 2:00', '1시 반', '12', '미정', '']
    .forEach((s) => {
      const t = parseEventTime_(s);
      Logger.log(JSON.stringify(s) + ' → ' + (t ? formatTime_(t) : '없음'));
    });
}

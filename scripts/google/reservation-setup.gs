/**
 * 루시앤폴스냅 예약 접수 도구 (Google Apps Script)
 *
 * lucynpaulsnap@gmail.com 계정의 script.google.com 새 프로젝트에 붙여 넣고 setup()을 한 번 실행한다.
 * 만드는 것:
 *   1. 구글 폼 "루시앤폴스냅 돌스냅 예약 신청서"
 *   2. 응답이 쌓이는 시트 "루시앤폴스냅 예약 접수" (+ 상태·예약금 입금일·메모 열)
 *   3. 캘린더 "루시앤폴스냅 촬영 일정" (사이트에 공개할 마감 달력)
 *   4. 트리거: 신청서가 들어오면 고객 영수증 문서를 만들고 메일 알림, 시트에서 상태를 "확정"으로 바꾸면 달력에 1부/2부 마감 표시
 *
 * 하루 두 팀(1부·2부)까지 촬영한다. 마감 표시도 1부·2부별로 한다.
 * 신청서에는 시간대 질문이 없고, "행사 시작 시간"(24시간 목록)이 14시 전이면 1부, 14시부터는 2부로 본다.
 * 달력에는 고객 정보를 넣지 않는다. 공개 달력이기 때문이다.
 *
 * 영수증은 드라이브 "고객영수증안내" 폴더(공유하지 않음)에 구글 문서로 쌓인다. 문자·카톡으로 복사해 보내는 용도다.
 * 영수증의 예약금 계좌는 스크립트 속성 DEPOSIT_ACCOUNT에서 읽는다. 신청서 안내 문구의 계좌는 사장님 요청으로 DEPOSIT_NOTICE에 공개한다.
 * 기존 신청의 영수증은 createReceiptsForExisting()을 한 번 실행해 만든다.
 * 새 신청 디스코드 알림: 스크립트 속성 DISCORD_WEBHOOK_URL에 웹훅 주소를 넣고 testDiscordNotify()로 확인한다.
 *
 * 사이트 예약 달력은 doGet()을 웹 앱(실행: 나, 액세스: 모든 사용자)으로 배포한 주소에서 마감 날짜·시간대와
 * 가린 아기 이름(홍길동 → 홍○동)을 읽는다. 전체 이름은 웹 앱 밖으로 나가지 않는다.
 *
 * 이미 만든 폼을 "촬영 시간대" 삭제·"행사 시작 시간" 목록으로 바꿀 때는 migrateToEventTime()을,
 * 기존 종일 마감 일정을 바꿀 때는 migrateToSlots()를 한 번 실행한다.
 */

const NAMES = {
  form: '루시앤폴스냅 돌스냅 예약 신청서',
  sheet: '루시앤폴스냅 예약 접수',
  calendar: '루시앤폴스냅 촬영 일정',
  receiptFolder: '고객영수증안내',
};
const POLICY_URL = 'https://bongbongcola-bot.github.io/lucynpaul-snap/reservation.html';
const PRODUCTS = ['데이터', '싱글앨범', '앨범세트'];
const EXTRAS = ['초상권 활용 동의 (사진·영상을 포트폴리오에 사용)', '촬영 후기 작성', '짝꿍(지인 소개)'];
const STATUS = ['접수', '확정', '촬영완료', '납품완료', '취소'];
// 예전 신청서의 시간대 질문. 지금 신청서에는 없지만 시트의 예전 응답을 읽을 때 쓴다.
const SLOT_ITEM = '촬영 시간대';
const EVENT_TIME_ITEM = '행사 시작 시간';
const LEGACY_TIME_ITEM = '촬영 시작 시간';
// 09:00~20:00, 30분 간격. 구글 폼 시간 질문은 오전/오후로만 보여서 24시간 목록으로 고르게 한다.
const EVENT_TIMES = Array.from({ length: 23 }, (_, i) => String(9 + Math.floor(i / 2)).padStart(2, '0') + (i % 2 ? ':30' : ':00'));
const SLOT_SPLIT_HOUR = 14;
// title은 캘린더 일정 제목이다. 이미 만든 일정과 맞춰야 해서 바꾸지 않는다. legacyLabel은 예전 "촬영 시간대" 답이다.
const SLOTS = [
  { label: '1부 (10:00~14:00)', legacyLabel: '오전 (10:00~14:00)', title: '오전 예약 마감', start: '10:00', end: '14:00' },
  { label: '2부 (15:00~20:00)', legacyLabel: '오후 (15:00~20:00)', title: '오후 예약 마감', start: '15:00', end: '20:00' },
];
const LEGACY_BUSY_TITLE = '예약 마감';
const TZ = 'Asia/Seoul';
// 예약금 입금 계좌. 사장님 요청으로 홈페이지와 신청서에 공개한다.
const DEPOSIT_NOTICE = '예약금 10만 원 입금 부탁드립니다.\n신한 110-494-696262 정봉교';
const DEPOSIT_ITEM = '예약금 확인';
const DEPOSIT_CHOICE = '예약금 10만 원 입금 안내를 확인했습니다.';
const CONFIRMATION_MESSAGE =
  '신청서가 접수되었습니다. 예약금 10만 원을 입금해 주시면 확인 후 카카오톡으로 확정 안내를 드립니다.\n' +
  DEPOSIT_NOTICE.split('\n')[1] + '\n' +
  '입금자명에 아기 이름을 붙여 주세요. (예: 홍길동_아기이름)';
const FORM_DESCRIPTION = [
  DEPOSIT_NOTICE,
  '',
  '상담을 마친 뒤 작성해 주세요.',
  '신청서 작성과 예약금 입금이 모두 끝나면 예약이 확정됩니다. 입금 전에는 날짜가 잡히지 않습니다.',
  '1인 작가가 직접 촬영하며, 하루 두 가족(1부 10:00~14:00, 2부 15:00~20:00)까지 촬영합니다.',
].join('\n');

function setup() {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('FORM_ID')) throw new Error('이미 만들었습니다. 다시 만들려면 스크립트 속성을 지우세요.');

  const form = buildForm_();
  const ss = SpreadsheetApp.create(NAMES.sheet);
  form.setDestination(FormApp.DestinationType.SPREADSHEET, ss.getId());
  SpreadsheetApp.flush();
  const sheet = addManagementColumns_(ss);

  const cal = CalendarApp.createCalendar(NAMES.calendar, {
    timeZone: 'Asia/Seoul',
    summary: '루시앤폴스냅 예약 마감 날짜 (고객 정보 없음)',
  });

  props.setProperties({ FORM_ID: form.getId(), SHEET_ID: ss.getId(), CALENDAR_ID: cal.getId() });
  ScriptApp.newTrigger('onFormSubmit_').forForm(form).onFormSubmit().create();
  ScriptApp.newTrigger('onSheetEdit_').forSpreadsheet(ss).onEdit().create();

  Logger.log('FORM_EDIT=' + form.getEditUrl());
  Logger.log('FORM_PUBLIC=' + form.getPublishedUrl());
  Logger.log('SHEET=' + ss.getUrl() + ' (응답 탭: ' + sheet.getName() + ')');
  Logger.log('CALENDAR_ID=' + cal.getId());
}

function buildForm_() {
  const form = FormApp.create(NAMES.form);
  form.setDescription(FORM_DESCRIPTION);
  form.setCollectEmail(false);
  form.setLimitOneResponsePerUser(false);
  form.setConfirmationMessage(CONFIRMATION_MESSAGE);

  form.addTextItem().setTitle('예약자 성함').setRequired(true);
  form.addTextItem().setTitle('연락처').setHelpText('예: 010-1234-5678').setRequired(true)
    .setValidation(FormApp.createTextValidation().requireTextMatchesPattern('^0\\d{1,2}-?\\d{3,4}-?\\d{4}$')
      .setHelpText('휴대폰 번호 형식으로 적어 주세요.').build());
  addEmailItem_(form);
  form.addTextItem().setTitle('아기 이름').setRequired(true);
  form.addDateItem().setTitle('촬영 날짜').setRequired(true);
  addEventTimeItem_(form);
  form.addTextItem().setTitle('촬영 장소').setHelpText('지역과 장소 이름 (예: 청주 메리다컨벤션)').setRequired(true);
  form.addMultipleChoiceItem().setTitle('상품').setChoiceValues(PRODUCTS).setRequired(true);
  addAddressItem_(form);
  form.addCheckboxItem().setTitle('추가 신청').setHelpText('해당하는 항목을 모두 골라 주세요. 할인 혜택은 상담 때 안내드립니다.')
    .setChoiceValues(EXTRAS);
  form.addParagraphTextItem().setTitle('요청 사항').setHelpText('행사 순서, 꼭 담고 싶은 장면 등');
  form.addCheckboxItem().setTitle('예약 규정 확인')
    .setChoiceValues(['예약 절차와 변경·취소·환불 규정을 확인했습니다.']).setRequired(true);
  addDepositItem_(form);
  return form;
}

function addDepositItem_(form) {
  return form.addCheckboxItem().setTitle(DEPOSIT_ITEM).setHelpText(DEPOSIT_NOTICE)
    .setChoiceValues([DEPOSIT_CHOICE]).setRequired(true);
}

// 이미 만든 폼에 예약금 안내(설명 맨 위, 접수 완료 문구)와 맨 아래 "예약금 확인" 체크박스를 넣는다.
// 여러 번 실행해도 체크박스는 하나만 생긴다.
function addDepositNotice() {
  const form = FormApp.openById(PropertiesService.getScriptProperties().getProperty('FORM_ID'));
  form.setDescription(FORM_DESCRIPTION);
  form.setConfirmationMessage(CONFIRMATION_MESSAGE);
  const exists = form.getItems().some((it) => it.getTitle() === DEPOSIT_ITEM);
  if (!exists) addDepositItem_(form);
  Logger.log('예약금 안내 반영, 체크박스 ' + (exists ? '이미 있음' : '추가'));
}

const EMAIL_ITEM = '메일 주소';
const ADDRESS_ITEM = '배송 주소';

function addEmailItem_(form) {
  return form.addTextItem().setTitle(EMAIL_ITEM).setHelpText('예: lucy@example.com').setRequired(true)
    .setValidation(FormApp.createTextValidation().requireTextIsEmail().setHelpText('메일 주소 형식으로 적어 주세요.').build());
}

function addAddressItem_(form) {
  return form.addParagraphTextItem().setTitle(ADDRESS_ITEM)
    .setHelpText('앨범세트·싱글앨범·인화를 신청하신 분만 적어 주세요. 앨범과 인화 사진을 받으실 주소입니다.');
}

// 이미 만든 폼에 "메일 주소"(필수, 연락처 아래)와 "배송 주소"(선택, 상품 아래)를 넣는다. 여러 번 실행해도 하나씩만 생긴다.
function addContactQuestions() {
  const form = FormApp.openById(PropertiesService.getScriptProperties().getProperty('FORM_ID'));
  const find = (title) => form.getItems().find((it) => it.getTitle() === title);
  [[EMAIL_ITEM, addEmailItem_, '연락처'], [ADDRESS_ITEM, addAddressItem_, '상품']].forEach(([title, add, after]) => {
    if (find(title)) return Logger.log(title + ' 이미 있음');
    const item = add(form);
    form.moveItem(item.getIndex(), find(after).getIndex() + 1);
    Logger.log(title + ' 추가 (' + after + ' 아래)');
  });
}

function addEventTimeItem_(form) {
  return form.addListItem().setTitle(EVENT_TIME_ITEM)
    .setHelpText('돌잔치(행사)가 시작하는 시간을 골라 주세요. 14시 전 시작은 1부(10:00~14:00), 14시부터는 2부(15:00~20:00) 촬영입니다.')
    .setChoiceValues(EVENT_TIMES).setRequired(true);
}

// 이미 만든 폼에서 "촬영 시간대" 질문을 지우고, "촬영 시작 시간"(오전/오후 시간 선택)을
// "행사 시작 시간"(24시간 목록)으로 바꾼다. 시트의 예전 응답 열은 그대로 남는다. 한 번만 실행한다.
function migrateToEventTime() {
  const form = FormApp.openById(PropertiesService.getScriptProperties().getProperty('FORM_ID'));
  form.setDescription(FORM_DESCRIPTION);
  const find = (title) => form.getItems().find((it) => it.getTitle() === title);
  const slotItem = find(SLOT_ITEM);
  if (slotItem) form.deleteItem(slotItem);
  if (find(EVENT_TIME_ITEM)) return Logger.log('이미 바꿨습니다. 촬영 시간대 질문 ' + (slotItem ? '삭제' : '없음'));
  const oldTime = find(LEGACY_TIME_ITEM);
  const anchor = oldTime || find('촬영 날짜');
  const index = oldTime ? oldTime.getIndex() : anchor.getIndex() + 1;
  const item = addEventTimeItem_(form);
  form.moveItem(item.getIndex(), index);
  if (oldTime) form.deleteItem(form.getItems().find((it) => it.getTitle() === LEGACY_TIME_ITEM));
  Logger.log('촬영 시간대 질문 ' + (slotItem ? '삭제' : '없음') + ', 행사 시작 시간 질문 추가');
}

function addManagementColumns_(ss) {
  const sheet = ss.getSheets().find((s) => s.getFormUrl()) || ss.getSheets()[0];
  const lastCol = Math.max(sheet.getLastColumn(), 1);
  const headers = ['상태', '예약금 입금일', '메모'];
  sheet.getRange(1, lastCol + 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
  const statusRule = SpreadsheetApp.newDataValidation().requireValueInList(STATUS, true).build();
  sheet.getRange(2, lastCol + 1, 999, 1).setDataValidation(statusRule);
  sheet.setFrozenRows(1);
  return sheet;
}

function onFormSubmit_(e) {
  const r = answers_(e.response);
  const body = Object.keys(r).map((k) => k + ': ' + [].concat(r[k]).join(', ')).join('\n');
  const slot = slotOfAnswers_(r);
  const subject = ['[예약 신청]', r['촬영 날짜'], slot ? slot.label.split(' ')[0] : '', r['아기 이름']].filter(String).join(' ');
  let receipt;
  try {
    receipt = '고객 영수증: ' + createReceipt_(r).getUrl();
  } catch (err) {
    receipt = '고객 영수증을 만들지 못했습니다: ' + err.message;
  }
  MailApp.sendEmail(Session.getEffectiveUser().getEmail(), subject, receipt + '\n\n' + body);
  try {
    notifyDiscord_(r);
  } catch (err) {
    console.error('디스코드 알림 실패: ' + err.message);
  }
  // 예약 상세 캘린더(reservation-calendar.gs). 시트에 행이 아직 안 써졌으면 10분 주기 동기화가 이어받는다.
  try {
    if (typeof syncDetailCalendar === 'function') syncDetailCalendar();
  } catch (err) {
    console.error('예약 캘린더 반영 실패: ' + err.message);
  }
}

// 새 신청을 디스코드 채널로 알린다. 웹훅 주소는 공개 저장소에 올리지 않도록
// 스크립트 속성 DISCORD_WEBHOOK_URL에서 읽는다. 속성이 없으면 아무것도 하지 않는다.
function notifyDiscord_(r) {
  const props = PropertiesService.getScriptProperties();
  const url = props.getProperty('DISCORD_WEBHOOK_URL');
  if (!url) return false;
  const slot = slotOfAnswers_(r);
  const slotName = slot ? slot.label.split(' ')[0] : '';
  const rawTime = r[EVENT_TIME_ITEM] || r[LEGACY_TIME_ITEM];
  const time = rawTime instanceof Date ? Utilities.formatDate(rawTime, TZ, 'HH:mm') : rawTime || '';
  const date = r['촬영 날짜'] || '';
  let dateLabel = date || '-';
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    const day = new Date(date + 'T00:00:00+09:00');
    dateLabel = date + ' (' + '일월화수목금토'[Number(Utilities.formatDate(day, TZ, 'u')) % 7] + ')';
  }
  const baby = r['아기 이름'] || '-';
  const product = r['상품'] || '-';
  const extras = [].concat(r['추가 신청'] || []).join(', ');
  const fields = [
    { name: '📅 촬영 날짜', value: dateLabel, inline: true },
    { name: '⏰ 시간대', value: (slot ? slot.label : '-') + (time ? '\n행사 시작 ' + time : ''), inline: true },
    { name: '👶 아기 이름', value: baby, inline: true },
    { name: '📦 상품', value: product, inline: true },
  ];
  if (extras) fields.push({ name: '➕ 추가 신청', value: extras, inline: true });
  if (r['촬영 장소']) fields.push({ name: '📍 장소', value: String(r['촬영 장소']), inline: true });
  const sheetId = props.getProperty('SHEET_ID');
  const payload = {
    username: '루시앤폴스냅 예약 알림',
    // 휴대폰 푸시에는 content만 보이므로 한 줄 요약을 넣는다.
    content: '📸 새 예약 신청 · ' + [date, slotName, baby].filter(String).join(' · '),
    embeds: [{
      title: '새 예약 신청이 들어왔어요',
      url: sheetId ? 'https://docs.google.com/spreadsheets/d/' + sheetId + '/edit' : undefined,
      description: '상담 내용과 예약금 입금을 확인한 뒤 시트에서 상태를 "확정"으로 바꿔 주세요.',
      color: 0xa88b6a,
      fields: fields,
      footer: { text: '예약 신청서 · 시트 열기는 제목을 누르세요' },
      timestamp: new Date().toISOString(),
    }],
    allowed_mentions: { parse: [] },
  };
  const res = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  });
  if (res.getResponseCode() >= 300) throw new Error('HTTP ' + res.getResponseCode() + ' ' + res.getContentText().slice(0, 200));
  return true;
}

// 웹훅 주소를 넣은 뒤 한 번 실행해 디스코드에 시험 메시지가 오는지 확인한다. (처음 실행할 때 외부 연결 권한을 승인한다)
function testDiscordNotify() {
  const sent = notifyDiscord_({ '촬영 날짜': '2027-01-01', [EVENT_TIME_ITEM]: '11:30', '상품': '시험 알림', '아기 이름': '홍길동', '촬영 장소': '시험 장소' });
  Logger.log(sent ? '디스코드로 시험 알림을 보냈습니다.' : '스크립트 속성 DISCORD_WEBHOOK_URL이 없습니다.');
}

function answers_(response) {
  const r = {};
  response.getItemResponses().forEach((ir) => (r[ir.getItem().getTitle()] = ir.getResponse()));
  return r;
}

// 폼 답으로 1부·2부를 정한다. 예전 "촬영 시간대" 답이 있으면 그것을, 없으면 시작 시간이 14시 전이면 1부로 본다.
function slotOfAnswers_(r) {
  return slotOfAnswer_(r[SLOT_ITEM]) || slotOfHour_(hourOf_(r[EVENT_TIME_ITEM] || r[LEGACY_TIME_ITEM]));
}

function slotOfAnswer_(answer) {
  return SLOTS.find((s) => s.label === answer || s.legacyLabel === answer) || null;
}

function hourOf_(value) {
  if (value instanceof Date) return Number(Utilities.formatDate(value, TZ, 'H'));
  const hour = parseInt(String(value == null ? '' : value), 10);
  return isNaN(hour) ? null : hour;
}

function slotOfHour_(hour) {
  return hour == null ? null : hour < SLOT_SPLIT_HOUR ? SLOTS[0] : SLOTS[1];
}

// 신청 내용을 고객에게 그대로 보낼 수 있는 영수증 문서로 만든다. 같은 이름의 문서가 있으면 그것을 돌려준다.
function createReceipt_(r) {
  const folder = receiptFolder_();
  const slot = slotOfAnswers_(r);
  const day = new Date(r['촬영 날짜'] + 'T00:00:00+09:00');
  const name = [Utilities.formatDate(day, TZ, 'yyMMdd'), slot ? slot.label.split(' ')[0] : '', r['아기 이름'], '(' + r['예약자 성함'] + ')']
    .filter(String).join(' ');
  const existing = folder.getFilesByName(name);
  if (existing.hasNext()) return existing.next();

  const doc = DocumentApp.create(name);
  doc.getBody().setText(receiptText_(r, day, slot));
  doc.saveAndClose();
  const file = DriveApp.getFileById(doc.getId());
  file.moveTo(folder);
  return file;
}

function receiptFolder_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('RECEIPT_FOLDER_ID');
  if (id) {
    try {
      const folder = DriveApp.getFolderById(id);
      if (!folder.isTrashed()) return folder;
    } catch (err) {
      // 폴더가 지워졌으면 새로 만든다.
    }
  }
  const folder = DriveApp.createFolder(NAMES.receiptFolder);
  props.setProperty('RECEIPT_FOLDER_ID', folder.getId());
  return folder;
}

function receiptText_(r, day, slot) {
  const weekday = '월화수목금토일'[Number(Utilities.formatDate(day, TZ, 'u')) - 1];
  const or = (v) => ([].concat(v || []).join(', ') || '없음');
  const account = PropertiesService.getScriptProperties().getProperty('DEPOSIT_ACCOUNT');
  return [
    '[루시앤폴스냅 예약 신청 확인]',
    '안녕하세요, 루시앤폴스냅입니다.',
    '예약 신청서가 접수되었습니다. 아래 내용을 확인해 주세요.',
    '',
    '▶ 예약자: ' + r['예약자 성함'],
    '▶ 연락처: ' + r['연락처'],
    '▶ 아기 이름: ' + r['아기 이름'],
    '▶ 촬영 날짜: ' + Utilities.formatDate(day, TZ, 'yyyy년 M월 d일') + ' (' + weekday + ')',
    '▶ 촬영: ' + (slot ? slot.label : '상담 때 확인'),
    '▶ 행사 시작 시간: ' + (r[EVENT_TIME_ITEM] || r[LEGACY_TIME_ITEM] || '상담 때 확인'),
    '▶ 촬영 장소: ' + r['촬영 장소'],
    '▶ 상품: ' + r['상품'],
    '▶ 추가 신청: ' + or(r['추가 신청']),
    '▶ 요청 사항: ' + or(r['요청 사항']),
    '',
    '■ 예약금 안내',
    '예약금 10만 원을 아래 계좌로 입금해 주세요.',
    account || '(계좌는 카카오톡으로 안내드립니다)',
    '입금자명: ' + r['예약자 성함'] + '_' + r['아기 이름'],
    '예약금은 상품 금액에서 차감됩니다.',
    '',
    '신청서 작성과 예약금 입금이 모두 확인되면 예약이 확정됩니다.',
    '입금 전에는 날짜가 따로 잡히지 않아요.',
    '변경·취소 규정: ' + POLICY_URL,
  ].join('\n');
}

// 이미 들어온 신청서의 영수증을 만든다. 이미 있는 영수증은 건너뛴다.
function createReceiptsForExisting() {
  const form = FormApp.openById(PropertiesService.getScriptProperties().getProperty('FORM_ID'));
  form.getResponses().forEach((res) => Logger.log(createReceipt_(answers_(res)).getName()));
}

// 시트에서 상태를 "확정"으로 바꾸면 촬영 날짜의 1부/2부 시간대에 마감 일정을 만든다.
// "취소"로 바꾸면 같은 날 같은 시간대에 확정된 다른 예약이 없을 때 그 일정을 지운다.
function onSheetEdit_(e) {
  const sheet = e.range.getSheet();
  if (e.range.getRow() < 2 || e.range.getNumColumns() !== 1) return;
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  if (headers[e.range.getColumn() - 1] === EVENT_TIME_ITEM) {
    fillDerivedColumns_(sheet, e.range.getRow(), true);
    return;
  }
  if (headers[e.range.getColumn() - 1] !== '상태') return;
  if (e.value !== '확정' && e.value !== '취소') return;

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, headers.length).getValues();
    const row = rows[e.range.getRow() - 2];
    const slot = slotOf_(row, headers);
    const date = row[headers.indexOf('촬영 날짜')];
    if (!slot || !(date instanceof Date)) return;

    const cal = calendar_();
    const existing = busyEvents_(cal, date, slot);
    if (e.value === '확정' && existing.length === 0) createBusy_(cal, date, slot);
    if (e.value === '취소' && !hasOtherConfirmed_(rows, headers, date, slot, e.range.getRow() - 2)) {
      existing.forEach((ev) => ev.deleteEvent());
    }
    CacheService.getScriptCache().remove(BUSY_CACHE_KEY);
  } finally {
    lock.releaseLock();
  }
}

// 기존 종일 "예약 마감" 일정을 지우고, 시트의 확정 건으로 시간대 일정을 다시 만든다. 한 번만 실행한다.
function migrateToSlots() {
  const cal = calendar_();
  const legacy = cal.getEvents(new Date('2020-01-01T00:00:00+09:00'), new Date('2035-01-01T00:00:00+09:00'))
    .filter((ev) => ev.getTitle() === LEGACY_BUSY_TITLE);
  legacy.forEach((ev) => ev.deleteEvent());

  const sheet = responseSheet_();
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const rows = sheet.getLastRow() < 2 ? [] : sheet.getRange(2, 1, sheet.getLastRow() - 1, headers.length).getValues();
  let created = 0;
  rows.forEach((row) => {
    const date = row[headers.indexOf('촬영 날짜')];
    const slot = slotOf_(row, headers);
    if (row[headers.indexOf('상태')] !== '확정' || !slot || !(date instanceof Date)) return;
    if (busyEvents_(cal, date, slot).length === 0) {
      createBusy_(cal, date, slot);
      created++;
    }
  });
  CacheService.getScriptCache().remove(BUSY_CACHE_KEY);
  Logger.log('종일 마감 ' + legacy.length + '개 삭제, 시간대 마감 ' + created + '개 생성');
}

// 신청서 응답 시트에서 자동으로 채우는 칸. "촬영 시작 시간"과 "촬영 시간대"는 예전 신청서의 질문 열을 그대로 쓴다.
const SHOOT_LEAD_HOURS = 1;

// 빈칸을 채운다: 촬영 시작 시간 = 행사 시작 시간 1시간 전, 촬영 시간대 = 오전 (10:00~14:00) / 오후 (15:00~20:00)
// (14시부터 오후), 예약금 입금일 = 신청서 작성일(타임스탬프 날짜). 이미 적힌 값은 그대로 둔다.
// onlyRow와 force를 주면 그 행의 촬영 시작 시간·시간대를 행사 시작 시간으로 다시 계산한다(행사 시작 시간을 고쳤을 때).
// 행사 시작 시간이 없는 예전 응답은 예전 "촬영 시작 시간" 답으로 시간대만 정한다.
function fillDerivedColumns_(sheet, onlyRow, force) {
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
  const col = { ts: headers.indexOf('타임스탬프'), event: headers.indexOf(EVENT_TIME_ITEM), shoot: headers.indexOf(LEGACY_TIME_ITEM),
    slot: headers.indexOf(SLOT_ITEM), deposit: headers.indexOf('예약금 입금일') };
  if (Object.keys(col).some((k) => col[k] < 0)) return 0;
  const first = onlyRow || 2;
  const last = onlyRow || sheet.getLastRow();
  if (last < first) return 0;
  const range = sheet.getRange(first, 1, last - first + 1, headers.length);
  const values = range.getValues();
  const shown = range.getDisplayValues();
  const pad = (n) => String(n).padStart(2, '0');
  let filled = 0;
  values.forEach((row, i) => {
    const r = first + i;
    const blank = (k) => String(shown[i][col[k]]).trim() === '';
    if (blank('ts')) return;
    const event = parseEventTime_(shown[i][col.event]);
    const base = event || parseEventTime_(shown[i][col.shoot]);
    if (event && (force || blank('shoot'))) {
      sheet.getRange(r, col.shoot + 1).setValue(pad(Math.max(event.h - SHOOT_LEAD_HOURS, 0)) + ':' + pad(event.m));
      filled++;
    }
    const slot = base ? slotOfHour_(base.h) : null;
    if (slot && ((force && event) || blank('slot'))) {
      sheet.getRange(r, col.slot + 1).setValue(slot.legacyLabel);
      filled++;
    }
    if (blank('deposit') && row[col.ts] instanceof Date) {
      sheet.getRange(r, col.deposit + 1).setValue(Utilities.formatDate(row[col.ts], TZ, 'yyyy-MM-dd'));
      filled++;
    }
  });
  if (filled) SpreadsheetApp.flush();
  return filled;
}

const BUSY_CACHE_KEY = 'busy';

// 사이트 달력용 웹 앱. 마감 날짜·시간대와 가린 아기 이름만 내보낸다. 5분 동안 캐시한다.
function doGet() {
  const cache = CacheService.getScriptCache();
  let json = cache.get(BUSY_CACHE_KEY);
  if (!json) {
    const now = Date.now();
    let names = {};
    try {
      names = confirmedNames_();
    } catch (err) {
      console.error('아기 이름을 읽지 못했습니다: ' + err.message);
    }
    const busy = calendar_().getEvents(new Date(now - 40 * 864e5), new Date(now + 400 * 864e5))
      .map((ev) => {
        const slot = SLOTS.find((s) => s.title === ev.getTitle());
        if (!slot) return null;
        const item = { date: Utilities.formatDate(ev.getStartTime(), TZ, 'yyyy-MM-dd'), slot: slot === SLOTS[0] ? 'am' : 'pm' };
        const name = names[item.date + '|' + item.slot];
        if (name) item.name = name;
        return item;
      })
      .filter(Boolean);
    json = JSON.stringify({ busy });
    cache.put(BUSY_CACHE_KEY, json, 300);
  }
  return ContentService.createTextOutput(json).setMimeType(ContentService.MimeType.JSON);
}

// 시트에서 '확정'인 예약의 아기 이름을 가려서 "yyyy-MM-dd|am" 키로 모은다. 한 시간대에 여러 건이면 · 로 잇는다.
function confirmedNames_() {
  const sheet = responseSheet_();
  if (sheet.getLastRow() < 2) return {};
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const dateCol = headers.indexOf('촬영 날짜');
  const statusCol = headers.indexOf('상태');
  const nameCol = headers.indexOf('아기 이름');
  if (dateCol < 0 || statusCol < 0 || nameCol < 0) return {};
  const names = {};
  sheet.getRange(2, 1, sheet.getLastRow() - 1, headers.length).getValues().forEach((row) => {
    const date = row[dateCol];
    const slot = slotOf_(row, headers);
    const masked = maskBabyName_(row[nameCol]);
    if (row[statusCol] !== '확정' || !slot || !(date instanceof Date) || !masked) return;
    const key = Utilities.formatDate(date, TZ, 'yyyy-MM-dd') + '|' + (slot === SLOTS[0] ? 'am' : 'pm');
    names[key] = names[key] ? names[key] + '·' + masked : masked;
  });
  return names;
}

// 아기 이름 가운데를 ○로 가린다. 홍길동 → 홍○동, 남궁민수 → 남○○수, 길동 → 길○, 쌍둥이 "가나다, 라마바" → 가○다·라○바
// 괄호 속 태명·메모는 버린다.
function maskBabyName_(raw) {
  return String(raw == null ? '' : raw)
    .replace(/\([^)]*\)/g, '')
    .split(/[,/&+、]/)
    .map((part) => {
      const chars = Array.from(part.replace(/\s+/g, ''));
      if (chars.length === 0) return '';
      if (chars.length === 1) return '○';
      if (chars.length === 2) return chars[0] + '○';
      return chars[0] + '○'.repeat(chars.length - 2) + chars[chars.length - 1];
    })
    .filter(String)
    .join('·');
}

// 아기 이름 가리기 확인용. 스크립트 편집기에서 실행하면 로그에 결과가 나온다.
function testMaskBabyName() {
  ['홍길동', '길동', '남궁민수', '홍 길 동', '홍길동(튼튼이)', '김하나, 김두리', 'Lucas', '', '한'].forEach((n) =>
    Logger.log(JSON.stringify(n) + ' → ' + JSON.stringify(maskBabyName_(n))));
}

function responseSheet_() {
  const ss = SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('SHEET_ID'));
  return ss.getSheets().find((s) => s.getFormUrl()) || ss.getSheets()[0];
}

function calendar_() {
  return CalendarApp.getCalendarById(PropertiesService.getScriptProperties().getProperty('CALENDAR_ID'));
}

// 시트 행의 1부·2부. 예전 "촬영 시간대" 답, "행사 시작 시간", 예전 "촬영 시작 시간" 순으로 본다.
function slotOf_(row, headers) {
  const col = (title) => headers.indexOf(title);
  const cell = (title) => (col(title) < 0 ? '' : row[col(title)]);
  return slotOfAnswer_(cell(SLOT_ITEM))
    || slotOfHour_(hourOf_(cell(EVENT_TIME_ITEM) === '' ? cell(LEGACY_TIME_ITEM) : cell(EVENT_TIME_ITEM)));
}

function slotRange_(date, slot) {
  const day = Utilities.formatDate(date, TZ, 'yyyy-MM-dd');
  return [new Date(day + 'T' + slot.start + ':00+09:00'), new Date(day + 'T' + slot.end + ':00+09:00')];
}

function busyEvents_(cal, date, slot) {
  const [start, end] = slotRange_(date, slot);
  return cal.getEvents(start, end).filter((ev) => ev.getTitle() === slot.title);
}

function createBusy_(cal, date, slot) {
  const [start, end] = slotRange_(date, slot);
  cal.createEvent(slot.title, start, end);
}

// 같은 날 같은 시간대에 확정된 다른 예약이 있으면 마감 표시를 남긴다.
function hasOtherConfirmed_(rows, headers, date, slot, editedIndex) {
  const dateCol = headers.indexOf('촬영 날짜');
  const statusCol = headers.indexOf('상태');
  const key = Utilities.formatDate(date, TZ, 'yyyy-MM-dd');
  return rows.some((r, i) => i !== editedIndex && r[statusCol] === '확정' && r[dateCol] instanceof Date
    && Utilities.formatDate(r[dateCol], TZ, 'yyyy-MM-dd') === key && slotOf_(r, headers) === slot);
}

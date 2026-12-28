/* 월별 내역에 넣을 거래만 읽는다. 잔액은 가계부에서 계산한다. */
window.LedgerExcel = (() => {
  const headers = ['날짜', '수입', '지출', '잔액', '비고'];
  const text = v => String(v ?? '').trim();
  function money(v) {
    if (v == null || text(v) === '' || text(v) === '-') return 0;
    const digits = text(v).replace(/원$/, '').trim();
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(digits)) throw Error('금액은 0 이상의 원 단위 숫자로 입력하세요.');
    const n = Number(digits.replace(/,/g, ''));
    if (!Number.isSafeInteger(n)) throw Error('금액이 너무 큽니다.');
    return n;
  }
  function yearOutOfRange(y) { return y < 1000 || y > 9999; }
  function date(v, date1904, months) {
    let y, m, d;
    if (typeof v === 'number') {
      const parsed = XLSX.SSF.parse_date_code(v, {date1904});
      if (parsed) ({y, m, d} = parsed);
    } else {
      const match = text(v).match(/^(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})[.일]?$/);
      if (match) [y,m,d] = match.slice(1).map(Number);
    }
    const test = new Date(Date.UTC(y, m - 1, d));
    if (test.getUTCFullYear() !== y || test.getUTCMonth() !== m - 1 || test.getUTCDate() !== d) throw Error('날짜를 확인하세요 (예: 2026-11-30).');
    const key = `${y}-${String(m).padStart(2,'0')}`;
    if (yearOutOfRange(y) || (months && !months.includes(key))) throw Error('가계부에서 지원하지 않는 월입니다.');
    return `${key}-${String(d).padStart(2,'0')}`;
  }
  function read(buffer, months) {
    const book = XLSX.read(buffer, {type:'array'});
    const rows = [], errors = [];
    let matched = false;
    for (const name of book.SheetNames) {
      const lines = XLSX.utils.sheet_to_json(book.Sheets[name], {header:1, range:0, raw:true, blankrows:true});
      const start = lines.findIndex(line => headers.every(h => line.some(c => text(c) === h)));
      if (start < 0) continue;
      matched = true;
      const cols = headers.map(h => lines[start].findIndex(c => text(c) === h));
      lines.slice(start+1).forEach((line, i) => {
        const [when, inc, exp,, memo] = cols.map(c => line[c]);
        if ([when,inc,exp,memo].every(v => text(v) === '')) return;
        try {
          const income = money(inc), expense = money(exp);
          if (!(income || expense) || (income && expense)) throw Error('수입 또는 지출 한쪽에만 금액을 입력하세요.');
          rows.push({date:date(when, !!book.Workbook?.WBProps?.date1904, months), income, expense, note:text(memo)});
        } catch (err) { errors.push(`${name} ${start+i+2}행: ${err.message}`); }
      });
    }
    if (!matched) throw Error('날짜 · 수입 · 지출 · 잔액 · 비고 제목이 같은 줄에 있는지 확인하세요.');
    if (errors.length) throw Error(errors.slice(0,4).join('\n') + (errors.length > 4 ? `\n외 ${errors.length-4}행` : ''));
    if (!rows.length) throw Error('가져올 거래가 없습니다.');
    return rows;
  }
  function template() {
    const sheet = XLSX.utils.aoa_to_sheet([headers]);
    sheet['!cols'] = [14,14,14,14,32].map(wch => ({wch}));
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book,sheet,'월별 내역');
    XLSX.writeFile(book,'월별내역_입력양식.xlsx');
  }
  return {read,template};
})();


import { nameCells, needsName } from './stack-rows';

const table = (html: string) => { document.body.innerHTML = `<table>${html}</table>`; return document.querySelector('table')!; };

describe('stacked rows', () => {
  it('names only the columns whose values do not say what they are', () => {
    expect(needsName('Status')).toBe(false);
    expect(needsName('')).toBe(false);
    expect(needsName('Failed')).toBe(true);
  });
  it('gives each cell its column name and marks the empty ones', () => {
    const t = table('<thead><tr><th>Rule</th><th>Type</th><th>Failed</th><th>Tags</th><th></th></tr></thead><tbody><tr><td>Income</td><td>Table</td><td>3</td><td>—</td><td><button></button></td></tr></tbody>');
    nameCells(t);
    const [name, type, failed, tags, act] = Array.from(t.tBodies[0].rows[0].cells);
    expect(failed.dataset.of).toBe('Failed');
    expect(type.dataset.of).toBeUndefined();
    expect(name.hasAttribute('data-none')).toBe(false);
    expect(tags.hasAttribute('data-none')).toBe(true);
    expect(act.hasAttribute('data-none')).toBe(false);
  });
  it('leaves a row with other cells than the head alone', () => {
    const t = table('<thead><tr><th>Rule</th><th>Failed</th></tr></thead><tbody><tr><td colspan="2">Group</td></tr></tbody>');
    nameCells(t);
    expect(t.querySelector('td')!.dataset.of).toBeUndefined();
  });
});

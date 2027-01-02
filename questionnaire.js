const { answerFor } = require('./candidate');

const selector = 'input:not([type=hidden],[type=submit],[type=button]), select, textarea';

async function inspect(form) {
  return form.locator(selector).evaluateAll(fields => fields.map(el => {
    const text = node => node?.textContent?.trim() || '';
    const label = [...(el.labels || [])].map(node => {
      const copy = node.cloneNode(true);
      copy.querySelectorAll('input,select,textarea').forEach(child => child.remove());
      return text(copy);
    }).filter(Boolean).join(' ');
    const aria = (el.getAttribute('aria-labelledby') || '').split(/\s+/)
      .map(id => text(document.getElementById(id))).join(' ').trim() || el.getAttribute('aria-label');
    const radio = el.type === 'radio';
    const legend = text(el.closest('fieldset')?.querySelector(':scope > legend'));
    return {
      type: el.type, name: el.name, disabled: el.disabled || el.readOnly,
      question: radio ? legend : label || aria || el.placeholder || el.name,
      option: radio ? label || aria || el.value : '',
      options: el.options ? [...el.options].map(o => o.disabled ? '' : o.label.trim()) : [],
    };
  }));
}

async function plan(form, candidate, country) {
  if (await form.locator('[role=radio]:not(input),[role=checkbox],[role=combobox]:not(select),[contenteditable=true]').count()) return;
  const fields = await inspect(form);
  if (!fields.length || fields.length > 20) return;
  const actions = [];
  const groups = new Set();
  for (const [index, info] of fields.entries()) {
    if (info.disabled || !['text','textarea','number','select-one','radio'].includes(info.type)) return;
    const field = form.locator(selector).nth(index);
    if (!await field.isVisible()) return;
    const answer = answerFor(info.question, candidate, country, info.type);
    if (!answer) return;
    if (info.type === 'radio') {
      if (!info.name || !/^(yes|no)$/i.test(answer)) return;
      if (groups.has(info.name)) continue;
      groups.add(info.name);
      const choices = fields.filter(f => f.type === 'radio' && f.name === info.name);
      if (choices.length !== 2 || choices.some(f => f.question !== info.question) ||
          choices.map(f => f.option.toLowerCase()).sort().join(',') !== 'no,yes') return;
      const target = choices.find(f => f.option.toLowerCase() === answer.toLowerCase());
      actions.push({ index: fields.indexOf(target), kind: 'check' });
    } else if (info.type === 'select-one') {
      const matches = info.options.filter(o => o.toLowerCase() === answer.toLowerCase());
      if (matches.length !== 1) return;
      actions.push({ index, kind: 'select', value: matches[0] });
    } else {
      if (info.type === 'number' && !/^\d+(\.\d+)?$/.test(answer)) return;
      actions.push({ index, kind: 'fill', value: answer });
    }
  }
  return { fields, actions };
}

async function prepareForm(form, candidate, country) {
  const submit = form.getByRole('button', { name: /^(apply|submit|submit application)$/i });
  if (await submit.count() !== 1) return null;
  const initial = await plan(form, candidate, country);
  if (!initial) return null;
  const controls = form.locator(selector);
  const unchanged = async () => JSON.stringify(await inspect(form)) === JSON.stringify(initial.fields);
  for (const action of initial.actions) {
    if (!await unchanged()) return null;
    const field = controls.nth(action.index);
    const opts = { timeout: 3000 };
    if (action.kind === 'check') await field.check(opts);
    if (action.kind === 'fill') await field.fill(action.value, opts);
    if (action.kind === 'select') await field.selectOption({ label: action.value }, opts);
  }
  // Re-evaluate conditional fields and actual values after change/blur handlers.
  await controls.nth(initial.actions.at(-1).index).blur({ timeout: 3000 });
  if (!await unchanged() || !await plan(form, candidate, country)) return null;
  for (const { index, kind, value } of initial.actions) {
    const field = controls.nth(index);
    if (!await field.evaluate(el => el.validity.valid)) return null;
    if (kind === 'check' && !await field.isChecked()) return null;
    if (kind === 'fill' && await field.inputValue() !== value) return null;
    if (kind === 'select' && await field.evaluate(el => el.selectedOptions[0]?.label.trim()) !== value) return null;
  }
  return await submit.count() === 1 && await submit.isEnabled() ? submit : null;
}

module.exports = { prepareForm };

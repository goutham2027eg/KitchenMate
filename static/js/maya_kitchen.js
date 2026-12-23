// Local commands shared by the voice panel, text chat and recipe actions.
(() => {
  const key = 'km.maya.timers.v1';
  const units = [
    ['volume', 1, 'ml milliliter milliliters millilitre millilitres'],
    ['volume', 1000, 'l liter liters litre litres'],
    ['volume', 240, 'cup cups'],
    ['volume', 15, 'tbsp tablespoon tablespoons'],
    ['volume', 5, 'tsp teaspoon teaspoons'],
    ['mass', 1, 'g gram grams'],
    ['mass', 1000, 'kg kilogram kilograms kilo kilos'],
    ['mass', 28.349523125, 'oz ounce ounces'],
    ['mass', 453.59237, 'lb lbs pound pounds'],
    ['temp', 1, 'c celsius centigrade'],
    ['temp', 1, 'f fahrenheit']
  ];
  const lookup = new Map();
  for (const [kind, factor, names] of units) {
    for (const name of names.split(' ')) lookup.set(name, {kind, factor});
  }
  const words = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'.split(' ');
  function number(value) {
    if (words.includes(value)) return words.indexOf(value);
    if (value === 'half') return 0.5;
    if (value === 'quarter') return 0.25;
    if (value.includes('/')) {
      const [a, b] = value.split('/');
      return Number(a) / Number(b);
    }
    return Number(value);
  }
  function convert(q) {
    const clean = q.replace(/degrees?\s*|°/g, '').replace(/\b(half|quarter) (?:of )?a /, '$1 ');
    const match = clean.match(/^(?:convert |what is )?(-?\d+\/\d+|-?\d*\.?\d+|[a-z]+)\s*([a-z]+) (?:in|to|into) ([a-z]+)$/)
      || clean.replace(/^how many ([a-z]+) (?:are )?in (.+)$/, '$2 in $1').match(/^(\d+\/\d+|\d*\.?\d+|[a-z]+)\s*([a-z]+) in ([a-z]+)$/);
    if (!match) return;
    const [, amount, from, to] = match;
    const a = lookup.get(from), b = lookup.get(to);
    if (!a || !b) return;
    const value = amount === 'a' ? 1 : number(amount);
    if (!Number.isFinite(value)) return 'Please use a valid quantity.';
    if (a.kind !== b.kind) return 'These units measure different things. For cups to grams, the ingredient matters.';
    let result = value * a.factor / b.factor;
    if (a.kind === 'temp' && from[0] !== to[0]) {
      result = from[0] === 'c' ? value * 1.8 + 32 : (value - 32) / 1.8;
    }
    const note = /^cups?$/.test(from) || /^cups?$/.test(to) ? ' I use a 240 ml cup.' : '';
    return value + ' ' + from + ' equals ' + Number(result.toPrecision(6)) + ' ' + to + '.' + note;
  }

  let timers = [];
  try {
    const saved = JSON.parse(sessionStorage.getItem(key));
    if (Array.isArray(saved)) timers = saved.filter(t => typeof t?.name === 'string' &&
      Number.isFinite(t.end) && (t.left === null || Number.isFinite(t.left))).slice(0, 8);
  } catch { /* Storage is optional. */ }
  const remaining = t => t.left ?? Math.max(0, t.end - Date.now());
  function time(t, spoken = false) {
    const seconds = Math.ceil(remaining(t) / 1000);
    if (!seconds) return 'Done';
    const m = Math.floor(seconds / 60), s = seconds % 60;
    if (!spoken) return m + ':' + String(s).padStart(2, '0');
    return [m && m + (m === 1 ? ' minute' : ' minutes'), s && s + (s === 1 ? ' second' : ' seconds')].filter(Boolean).join(' ');
  }
  let panel, list, interval;
  function tick() {
    const finished = [];
    timers.forEach((t, i) => {
      const row = list.children[i];
      const clock = row.querySelector('output');
      const display = time(t);
      if (clock.textContent !== display) clock.textContent = display;
      if (!remaining(t) && !t.done) {
        t.done = true;
        finished.push(t.name);
      }
    });
    if (finished.length) {
      panel.open = true;
      save();
      const message = 'Time is up for ' + finished.join(' and ') + '.';
      window.showToast?.(message, 'success');
      void window.mayaVoice?.speak(message);
    }
  }
  function save() {
    try { sessionStorage.setItem(key, JSON.stringify(timers)); } catch {}
    clearInterval(interval);
    if (!timers.length) {
      panel?.remove();
      panel = null;
      return;
    }
    if (!panel) {
      panel = document.createElement('details');
      panel.className = 'maya-timers';
      panel.open = true;
      list = document.createElement('div');
      panel.append(document.createElement('summary'), list);
      document.body.append(panel);
    }
    panel.firstChild.textContent = 'Kitchen timers (' + timers.length + ')';
    list.replaceChildren();
    for (const t of timers) {
      const row = document.createElement('div');
      const name = document.createElement('strong');
      name.textContent = t.name;
      const clock = document.createElement('output');
      clock.setAttribute('aria-live', 'off');
      clock.textContent = time(t);
      row.append(name, clock);
      for (const action of t.done ? ['Dismiss'] : [t.left === null ? 'Pause' : 'Resume', '+1 min', 'Cancel']) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = action;
        button.setAttribute('aria-label', action + ' ' + t.name);
        button.onclick = () => change(action.toLowerCase(), t);
        row.append(button);
      }
      list.append(row);
    }
    if (timers.some(t => !t.done && t.left === null)) interval = setInterval(tick, 250);
  }
  function start(ms, label) {
    ms = Math.round(ms);
    if (!Number.isFinite(ms) || ms < 1000 || ms > 86400000) return 'Choose a duration between one second and 24 hours.';
    if (timers.length >= 8) return 'Dismiss a timer before adding another. You can run eight at once.';
    const base = String(label || 'Kitchen').trim().slice(0, 40) || 'Kitchen';
    let name = base, index = 2;
    while (timers.some(t => t.name.toLowerCase() === name.toLowerCase())) name = base + ' ' + index++;
    const t = {name, end: Date.now() + ms, left: null, done: false};
    timers.push(t);
    save();
    panel.open = true;
    return name + ' timer started for ' + time(t, true) + '.';
  }
  function change(action, t) {
    if (!t) return timers.length ? 'Which timer? Say the name, such as ' + timers[0].name + '.' : 'There are no timers.';
    if (['dismiss', 'cancel', 'stop'].includes(action)) {
      timers.splice(timers.indexOf(t), 1);
      save();
      return t.name + ' timer removed.';
    }
    if (!remaining(t)) return t.name + ' is done.';
    if (action === 'pause') t.left = remaining(t);
    if (action === 'resume' && t.left !== null) {
      t.end = Date.now() + t.left;
      t.left = null;
    }
    if (action === '+1 min') {
      if (t.left === null) t.end += 60000;
      else t.left += 60000;
    }
    save();
    return describe(t);
  }
  const describe = t => t.name + (t.left === null ? ' — ' : ' paused — ') + time(t, true);
  function command(text) {
    const q = text.toLowerCase().trim().replace(/\s+/g, ' ').replace(/^(?:hey )?maya[ ,]+/, '').replace(/^please /, '').replace(/[.!?]+$/, '');
    if (/^(?:repeat|say that again|repeat that|மீண்டும் சொல்)$/.test(q)) return window.mayaVoice?.lastSpokenText || 'There is nothing to repeat yet.';
    const duration = q.replace(/^((?:set|start) (?:an? )?)timer (?:for )?/, '$1')
      .match(/^(?:set|start) (?:an? )?(?:(.+?) timer for )?(\d*\.?\d+|[a-z]+)[ -]?(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h)(?: (?:and )?(\d+|[a-z]+) ?(seconds?|secs?|s|minutes?|mins?|m))?(?: timer)?(?: (?:for |called |named )?(.+))?$/);
    if (duration && /\btimer\b/.test(q) && !/\b(?:and|then)\b/.test(duration[6] || '')) {
      const [, before, amount, unit, extra, secondUnit, after] = duration;
      const scale = {s:1000, m:60000, h:3600000};
      const extraMs = extra ? number(extra) * scale[secondUnit[0]] : 0;
      return start(number(amount) * scale[unit[0]] + extraMs, before || after);
    }
    if (/^(?:(?:show|list|check) (?:my |all )?)?timers?$|^how much time (?:is )?left$/.test(q)) {
      if (panel) panel.open = true;
      return timers.map(describe).join('. ') || 'There are no timers.';
    }
    const control = q.match(/^(pause|resume|cancel|stop|dismiss|check|how much time (?:is )?left on) (?:my |the )?(?:(.+) )?timer$/);
    if (control) {
      const name = control[2];
      const t = name ? timers.find(item => item.name.toLowerCase() === name) : timers.length === 1 ? timers[0] : null;
      if (name && !t) return 'No timer named ' + name + '.';
      return change(control[1], t);
    }
    return convert(q);
  }
  window.mayaKitchen = { command, start, cancel: () => change('cancel', timers.at(-1)) };
  document.addEventListener('click', event => {
    const button = event.target.closest('[data-maya-example]');
    if (!button) return;
    const input = document.getElementById('chatTextInput');
    if (input) {
      input.value = button.dataset.mayaExample;
      input.focus();
    }
  });
  save();
})();

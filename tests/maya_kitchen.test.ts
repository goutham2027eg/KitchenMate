import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';

const source = fs.readFileSync('static/js/maya_kitchen.js', 'utf8');
function kitchen() {
  let now = 0, saved = '', tick = () => {};
  const alerts: string[] = [];
  function element(tag: string) {
    return {
      tag, children: [] as any[], firstChild: null as any,
      append(...nodes: any[]) { this.children.push(...nodes); this.firstChild = this.children[0]; },
      replaceChildren() { this.children = []; },
      querySelector(name: string) { return this.children.find(n => n.tag === name); },
      setAttribute() {}, remove() {}
    };
  }
  const window: any = {mayaVoice: {speak: (s: string) => alerts.push(s), lastSpokenText:'Last answer'}};
  function reload() {
    vm.runInNewContext(source, {
      window, Date: {now: () => now},
      document: {createElement: element, body: element('body'), addEventListener() {}},
      sessionStorage: {getItem: () => saved, setItem: (_: string, s: string) => saved = s},
      setInterval: (fn: () => void) => { tick = fn; }, clearInterval() { tick = () => {}; }
    });
  }
  reload();
  return {reload, alerts, ask: (s: string) => window.mayaKitchen.command(s), advance(ms: number) {now += ms; tick();}};
}

test('Maya keeps timers independent and announces each deadline once across reloads', () => {
  const {ask, advance, reload, alerts} = kitchen();
  assert.match(ask('Hey Maya, set a ten minute timer for rice'), /10 minutes/);
  assert.match(ask('start timer for 30 seconds for tea'), /tea/);
  assert.match(ask('cancel timer'), /Which timer/);
  advance(10000);
  assert.match(ask('pause tea timer'), /20 seconds/);
  reload();
  advance(590000);
  assert.deepEqual(alerts, ['Time is up for rice.']);
  assert.match(ask('resume tea timer'), /20 seconds/);
  advance(21000);
  reload();
  advance(5000);
  assert.equal(alerts.length, 2);
  assert.match(ask('dismiss rice timer'), /removed/);
  assert.match(ask('cancel tea timer'), /removed/);
  assert.match(ask('list timers'), /no timers/);
});

test('Maya handles fractions, temperature, weight, incompatible units and repeat', () => {
  const {ask} = kitchen();
  assert.match(ask('Convert 1/2 cup to ml'), /120 ml/);
  assert.match(ask('How many teaspoons in one tablespoon?'), /3 teaspoons/);
  assert.match(ask('180 degrees Celsius to Fahrenheit'), /356/);
  assert.match(ask('32°F to C'), /equals 0/);
  assert.match(ask('two kg in grams'), /2000/);
  assert.match(ask('1 cup to grams'), /ingredient/);
  assert.match(ask('start a 0 second timer'), /duration/);
  assert.equal(ask('say that again'), 'Last answer');
  assert.equal(ask('add rice to cart'), undefined);
});

test('Voice and chat share the same local commands without a server request', async () => {
  const {ask} = kitchen();
  const replies: string[] = [];
  const window: any = {mayaKitchen:{command:ask}};
  const context = vm.createContext({window, AbortController, document:{addEventListener() {}}});
  const voice = fs.readFileSync('static/js/maya_voice.js', 'utf8').split('window.mayaVoice = new MayaVoiceEngine();')[0];
  const engine = vm.runInContext(voice + '\nObject.create(MayaVoiceEngine.prototype)', context);
  Object.assign(engine, {
    STATES:{THINKING:'thinking'}, turnCount:0, stopListening() {}, updateTranscript() {},
    setState() {}, appendConversationTurn() {}, resumeOrIdle() {}, speak(s: string) { replies.push(s); }
  });
  window.mayaVoice = engine;
  await engine.processInput('Hey Maya, set a timer for 2 minutes and 30 seconds for soup');
  assert.match(replies[0], /soup timer started for 2 minutes 30 seconds/);
  const chat = vm.runInContext(fs.readFileSync('static/js/chat.js', 'utf8') + '\nObject.create(ChatManager.prototype)', context);
  chat.appendMessage = () => {};
  await chat.sendMessage('pause soup timer');
  assert.match(replies[1], /soup paused/);
  await engine.processInput('Convert half a cup to ml');
  assert.match(replies[2], /120 ml/);
});

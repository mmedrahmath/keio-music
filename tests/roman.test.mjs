import test from 'node:test';
import assert from 'node:assert/strict';
import { romanize, detectScript } from '../js/roman.js';

test('Hindi Devanagari romanization', () => {
  assert.equal(romanize('नमस्ते'), 'namaste');
  assert.equal(romanize('दिल'), 'dil');
  assert.equal(romanize('राम'), 'raam');
  assert.equal(romanize('मोहम्मद'), 'mohammad');
});

test('Tamil romanization', () => {
  assert.equal(romanize('வணக்கம்'), 'vanakkam');
  assert.equal(romanize('அன்பு'), 'anbu');
  assert.equal(romanize('காதல்'), 'kaathal');
});

test('Urdu romanization', () => {
  assert.equal(romanize('سلام'), 'salaam');
  assert.equal(romanize('دل'), 'dil');
  assert.equal(romanize('محبت'), 'mohabbat');
  assert.equal(romanize('میرے رشک قمر'), 'mere rashk qamar');
});

test('Telugu, Bengali and Punjabi romanization', () => {
  assert.equal(romanize('ప్రేమ'), 'preema');
  assert.equal(romanize('నమస్కారం'), 'namaskaaram');
  assert.equal(romanize('ভালোবাসা'), 'bhalobasa');
  assert.equal(romanize('আমি'), 'ami');
  assert.equal(romanize('ਪਿਆਰ'), 'piyaar');
  assert.equal(romanize('ਪੰਜਾਬੀ'), 'panjaabee');
});

test('Latin text passes through and script detection works', () => {
  assert.equal(romanize('Hello Keio'), 'Hello Keio');
  assert.equal(detectScript('दिल'), 'devanagari');
  assert.equal(detectScript('دل'), 'urdu');
  assert.equal(detectScript('வணக்கம்'), 'tamil');
});

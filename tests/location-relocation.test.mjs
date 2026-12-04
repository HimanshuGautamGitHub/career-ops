import { test } from 'node:test';
import assert from 'node:assert/strict';
import { titleSignalsRelocation, withRelocationRescue } from '../location-relocation.mjs';
import { buildLocationFilter } from '../scan.mjs';

test('reads a relocation offer in the title', () => {
  for (const title of [
    'Associate Director, Global HR Service Delivery (Bangkok Based -Relocation provided)',
    'Director, HRBP (Bangkok-based, Relocation Provided)',
    'Talent Lead - Relocation Assistance Available',
    'Head of Talent (with relocation)',
    'L&D Manager, relocation package',
  ]) assert.equal(titleSignalsRelocation(title), true, title);
});

test('does not read a relocation job or a refusal as an offer', () => {
  for (const title of [
    'Relocation Specialist',
    'Global Mobility & Relocation Manager',
    'Relocation Support Specialist',
    'Talent Manager (no relocation provided)',
    'Talent Manager - relocation not offered',
    'Talent Manager',
    '',
    null,
  ]) assert.equal(titleSignalsRelocation(title), false, String(title));
});

test('is off unless the option is set', () => {
  const base = () => false;
  assert.equal(withRelocationRescue(base, { allow: ['Hyderabad'] }), base);
  assert.equal(withRelocationRescue(base, null), base);
});

test('rescues a relocation title the location filter rejected', () => {
  const filter = buildLocationFilter({ allow: ['Hyderabad'], relocation_title_fallback: true });
  assert.equal(filter('Bangkok, Thailand', undefined, 'Director, HRBP (Bangkok-based, Relocation Provided)'), true);
  assert.equal(filter('Bangkok, Thailand', undefined, 'Director, HRBP'), false);
  assert.equal(filter('Hyderabad, India', undefined, 'Director, HRBP'), true);
});

test('without the option the same posting stays rejected', () => {
  const filter = buildLocationFilter({ allow: ['Hyderabad'] });
  assert.equal(filter('Bangkok, Thailand', undefined, 'Director, HRBP (Bangkok-based, Relocation Provided)'), false);
});

test('never rescues a blocked location', () => {
  const title = 'Director, HRBP (Relocation Provided)';
  const blocked = buildLocationFilter({ allow: ['Hyderabad'], block: ['Thailand'], relocation_title_fallback: true });
  assert.equal(blocked('Bangkok, Thailand', undefined, title), false);
  const hard = buildLocationFilter({ allow: ['Hyderabad'], block_hard: ['Thailand'], relocation_title_fallback: true });
  assert.equal(hard('Bangkok, Thailand', undefined, title), false);
});

test('rescues past a workplace policy, including the policy-only recheck', () => {
  const filter = buildLocationFilter({
    allow: ['Hyderabad', 'Remote', 'India'],
    relocation_title_fallback: true,
    workplace_policy: { onsite_locations: ['Hyderabad'], remote_countries: ['IN'] },
  });
  const title = 'Associate Director, HR Operations (Bangkok Based -Relocation provided)';
  assert.equal(filter('Bangkok, Thailand', undefined, title), true);
  assert.equal(filter.workplacePolicyOnly('Bangkok, Thailand', undefined, title), true);
  assert.equal(filter.workplacePolicyOnly('Bangkok, Thailand', undefined, 'Associate Director, HR Operations'), false);
});

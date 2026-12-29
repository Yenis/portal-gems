import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SERVER_SETTINGS,
  PORTALGEMS_RENDEZVOUS_URL,
  PORTALGEMS_TRANSIT_URL,
  availableServerChoices,
  isCustomServerUsable,
  isPublicServer,
  isPortalgemsConfigured,
  isValidRendezvousUrl,
  isValidTransitUrl,
  parseServerSettings,
  resolveServer,
  serializeServerSettings,
} from '../servers';

describe('resolveServer', () => {
  it('public means library defaults (empty config)', () => {
    expect(resolveServer({ choice: 'public' })).toEqual({});
  });

  it('portalgems returns the dedicated server URLs', () => {
    expect(resolveServer({ choice: 'portalgems' })).toEqual({
      rendezvousUrl: PORTALGEMS_RENDEZVOUS_URL,
      transitUrl: PORTALGEMS_TRANSIT_URL,
    });
  });

  it('custom passes through trimmed URLs, blanks become undefined', () => {
    expect(
      resolveServer({
        choice: 'custom',
        customRendezvousUrl: '  wss://me.example/v1  ',
        customTransitUrl: '   ',
      })
    ).toEqual({ rendezvousUrl: 'wss://me.example/v1', transitUrl: undefined });
  });
});

describe('isPublicServer', () => {
  const custom = (customRendezvousUrl?: string, customTransitUrl?: string) =>
    isPublicServer({ choice: 'custom', customRendezvousUrl, customTransitUrl });

  it('goes by the address that is really used', () => {
    expect(isPublicServer({ choice: 'public' })).toBe(true);
    expect(isPublicServer({ choice: 'portalgems' })).toBe(false);
    // What was once typed in as a custom address does not count now.
    expect(
      isPublicServer({ choice: 'portalgems', customRendezvousUrl: 'ws://relay.magic-wormhole.io:4000/v1' })
    ).toBe(false);
    expect(custom('wss://relay.example.com/v1')).toBe(false);
    expect(custom('ws://192.168.1.10:4000/v1')).toBe(false);
  });

  it('sees that a custom server without a rendezvous address is the public one', () => {
    expect(custom()).toBe(true);
    expect(custom('   ')).toBe(true);
    expect(custom('', 'tcp://my.example.com:4001')).toBe(true);
  });

  it('does not mind the public relay', () => {
    expect(custom('wss://my.example.com/v1', 'tcp://transit.magic-wormhole.io:4001')).toBe(false);
  });

  it('knows the public address however it is typed', () => {
    for (const url of [
      'ws://relay.magic-wormhole.io:4000/v1',
      '  WS://Relay.Magic-Wormhole.IO:4000/v1 ',
      'wss://relay.magic-wormhole.io./v1',
      'ws://me:secret@relay.magic-wormhole.io:4000/v1',
      'ws://magic-wormhole.io',
      'ws://relay.magic-wormhole.io?x=1',
    ]) {
      expect(custom(url), url).toBe(true);
    }
  });

  it('is not taken in by an address that only mentions it', () => {
    for (const url of [
      'wss://my-magic-wormhole.io/v1',
      'wss://magic-wormhole.io.example.com/v1',
      'wss://example.com/relay.magic-wormhole.io',
      'wss://example.com/?u=@relay.magic-wormhole.io',
      'not an address',
    ]) {
      expect(custom(url), url).toBe(false);
    }
  });
});

describe('availability', () => {
  it('default is the PortalGems server', () => {
    expect(DEFAULT_SERVER_SETTINGS.choice).toBe('portalgems');
  });

  it('shows portalgems now that its URLs are configured', () => {
    // Real (non-"example") URLs are set, so the option is available.
    expect(isPortalgemsConfigured()).toBe(true);
    expect(availableServerChoices()).toEqual(['public', 'portalgems', 'custom']);
  });
});

describe('parseServerSettings', () => {
  it('falls back to default on null/garbage/unknown choice', () => {
    expect(parseServerSettings(null)).toEqual(DEFAULT_SERVER_SETTINGS);
    expect(parseServerSettings('not json{')).toEqual(DEFAULT_SERVER_SETTINGS);
    expect(parseServerSettings('{"choice":"bogus"}').choice).toBe(
      DEFAULT_SERVER_SETTINGS.choice
    );
  });

  it('round-trips through serialize', () => {
    const s = {
      choice: 'custom' as const,
      customRendezvousUrl: 'wss://me.example/v1',
      customTransitUrl: 'tcp://me.example:4001',
    };
    expect(parseServerSettings(serializeServerSettings(s))).toEqual(s);
  });
});

describe('URL validation', () => {
  it('accepts ws/wss rendezvous, rejects others', () => {
    expect(isValidRendezvousUrl('wss://host/v1')).toBe(true);
    expect(isValidRendezvousUrl('ws://host:4000/v1')).toBe(true);
    expect(isValidRendezvousUrl('tcp://host:4001')).toBe(false);
    expect(isValidRendezvousUrl('http://host')).toBe(false);
    expect(isValidRendezvousUrl('garbage')).toBe(false);
  });

  it('accepts tcp relay with host+port, rejects others', () => {
    expect(isValidTransitUrl('tcp://host:4001')).toBe(true);
    expect(isValidTransitUrl('tcp://host')).toBe(false);
    expect(isValidTransitUrl('wss://host/v1')).toBe(false);
  });
});

describe('isCustomServerUsable', () => {
  it('needs at least one valid URL', () => {
    expect(isCustomServerUsable({ choice: 'custom' })).toBe(false);
    expect(
      isCustomServerUsable({ choice: 'custom', customRendezvousUrl: 'wss://h/v1' })
    ).toBe(true);
    expect(
      isCustomServerUsable({ choice: 'custom', customRendezvousUrl: 'bad' })
    ).toBe(false);
    expect(
      isCustomServerUsable({
        choice: 'custom',
        customRendezvousUrl: 'wss://h/v1',
        customTransitUrl: 'nope',
      })
    ).toBe(false);
  });
});

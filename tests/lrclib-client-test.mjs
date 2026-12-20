// M2 LRCLIB Client tests
// Run with: npx node --test tests/lyrics/lrclib-client-test.mjs
// Uses mock fetch for deterministic testing without real HTTP requests.

import test from "node:test";
import assert from "node:assert/strict";
import { LRCLIBClient, LyricsErrorCode, LyricsResult, LookupOptions } from "../src/lyrics/lrclib-client.ts";

// Mock fetch handler
let mockResponses = [];
let responseIndex = 0;

// Configure mock responses for LRCLIB API endpoints
function setupMockLRCLIBResponses() {
  // /api/get success with synced lyrics (Standard LRC)
  mockResponses.push({
    path: '/get?track_name=Test%20Track&artist_name=Test%20Artist',
    response: {
      plainLyrics: 'Just some text',
      syncedLyrics: '[00:00.00]Hello [00:01.50]World',
      instrumental: false,
      hasSyncedLyrics: true,
      hasWordSync: true,
      lyricsfile: null,
      track_name: 'Test Track',
      artist_name: 'Test Artist',
      album_name: 'Test Album',
      duration: 210
    },
    status: 200,
    headers: {}
  });

  // /api/get success without lyrics (instrumental)
  mockResponses.push({
    path: '/get?track_name=Instrumental%20Track&artist_name=Artist',
    response: {
      plainLyrics: '',
      syncedLyrics: '',
      instrumental: true,
      hasSyncedLyrics: false,
      hasWordSync: false,
      lyricsfile: null,
      track_name: 'Instrumental Track',
      artist_name: 'Artist',
      album_name: '',
      duration: 180
    },
    status: 200,
    headers: {}
  });

  // /api/get 404
  mockResponses.push({
    path: '/get?track_name=Unknown%20Track&artist_name=Artist',
    response: {},
    status: 404,
    headers: {}
  });

  // Reset index
  responseIndex = 0;
}

// Get next mock response for the given path
function getMockResponse(path) {
  if (responseIndex < mockResponses.length) {
    const resp = mockResponses[responseIndex];
    responseIndex++;
    if (resp.path === path) {
      return { response: resp.response, status: resp.status, headers: resp.headers };
    }
  }
  return null;
}

// Override fetch for testing
let originalFetch;
test.before(() => {
  originalFetch = global.fetch;
  global.fetch = async function(url, init) {
    const urlStr = typeof url === 'string' ? url : url.toString();
    const path = urlStr.split('?')[0];
    const mock = getMockResponse(path);
    if (mock) {
      return new Response(
        JSON.stringify(mock.response),
        {
          status: mock.status,
          headers: {
            'Content-Type': 'application/json',
            ...mock.headers
          }
        }
      );
    }
    return originalFetch(url, init);
  };
});

test.after(() => {
  global.fetch = originalFetch;
});

test.describe('LRCLIB Client M2', () => {
  test('/api/get success', async () => {
    setupMockLRCLIBResponses();
    const client = new LRCLIBClient();
    const options = {
      trackName: 'Test Track',
      artistName: 'Test Artist'
    };
    const result = await client.lookup(options);
    assert(result.status === 'found', '/api/get should return found');
    assert(result.data.instrumental === false, 'should not be instrumental');
    assert(result.data.hasWordSync === true, 'should have word sync');
    assert(result.data.lines.length === 2, 'should have 2 lines');
  });

  test('/api/get instrumental', async () => {
    setupMockLRCLIBResponses();
    const client = new LRCLIBClient();
    const options = {
      trackName: 'Instrumental Track',
      artistName: 'Artist'
    };
    const result = await client.lookup(options);
    assert(result.status === 'found', '/api/get instrumental should return found');
    assert(result.data.instrumental === true, 'should be instrumental');
    assert(result.data.hasWordSync === false, 'should not have word sync');
    assert(result.data.lines.length === 0, 'should have 0 lines');
  });

  test('/api/get 404', async () => {
    setupMockLRCLIBResponses();
    const client = new LRCLIBClient();
    const options = {
      trackName: 'Unknown Track',
      artistName: 'Artist'
    };
    const result = await client.lookup(options);
    assert(result.status === 'not_found', '/api/get 404 should return not_found');
  });

  test('/api/get success with plain lyrics', async () => {
    setupMockLRCLIBResponses();
    global.fetch = async function(url) {
      return new Response(JSON.stringify({
        plainLyrics: 'Just some text without timestamps',
        syncedLyrics: '',
        instrumental: false,
        hasSyncedLyrics: false,
        hasWordSync: false,
        lyricsfile: null,
        track_name: 'Test Track',
        artist_name: 'Test Artist',
        album_name: '',
        duration: 210
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    const client = new LRCLIBClient();
    const options = {
      trackName: 'Test Track',
      artistName: 'Test Artist'
    };
    const result = await client.lookup(options);
    assert(result.status === 'found', 'should find plain lyrics');
    assert(result.data.plain === 'Just some text without timestamps', 'plain lyrics should match');
    assert(result.data.lines.length === 0, 'no lines for plain lyrics');
  });

  test('/api/get Standard LRC', async () => {
    setupMockLRCLIBResponses();
    global.fetch = async function(url) {
      return new Response(JSON.stringify({
        plainLyrics: '',
        syncedLyrics: '[00:00.00]Hello [00:01.50]World',
        instrumental: false,
        hasSyncedLyrics: true,
        hasWordSync: true,
        lyricsfile: null,
        track_name: 'Test Track',
        artist_name: 'Test Artist',
        album_name: '',
        duration: 210
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    const client = new LRCLIBClient();
    const options = {
      trackName: 'Test Track',
      artistName: 'Test Artist'
    };
    const result = await client.lookup(options);
    assert(result.status === 'found', 'should find LRC');
    assert(result.data.lines.length === 2, 'should have 2 lines');
    assert(result.data.lines[0].text === 'Hello', 'first line text');
    assert(result.data.lines[0].startTime === 0, 'first line startTime');
    assert(result.data.lines[1].text === 'World', 'second line text');
    assert(result.data.lines[1].startTime === 1.5, 'second line startTime');
  });

  test('instrumental', async () => {
    setupMockLRCLIBResponses();
    global.fetch = async function(url) {
      return new Response(JSON.stringify({
        plainLyrics: '',
        syncedLyrics: '',
        instrumental: true,
        hasSyncedLyrics: false,
        hasWordSync: false,
        lyricsfile: null,
        track_name: 'Instrumental',
        artist_name: 'Artist',
        album_name: '',
        duration: 180
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    const client = new LRCLIBClient();
    const options = {
      trackName: 'Instrumental',
      artistName: 'Artist'
    };
    const result = await client.lookup(options);
    assert(result.status === 'found', 'instrumental should return found');
    assert(result.data.instrumental === true, 'should be instrumental');
    assert(result.data.hasWordSync === false, 'no word sync');
  });

  test('no fabricated timestamps', async () => {
    setupMockLRCLIBResponses();
    global.fetch = async function(url) {
      return new Response(JSON.stringify({
        plainLyrics: 'No timestamps here',
        syncedLyrics: '',
        instrumental: false,
        hasSyncedLyrics: false,
        hasWordSync: false,
        lyricsfile: null,
        track_name: 'No Timestamps',
        artist_name: 'Artist',
        album_name: '',
        duration: 210
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    const client = new LRCLIBClient();
    const options = {
      trackName: 'No Timestamps',
      artistName: 'Artist'
    };
    const result = await client.lookup(options);
    assert(result.status === 'found', 'should find plain lyrics');
    assert(result.data.plain === 'No timestamps here', 'plain text preserved');
    assert(result.data.lines.length === 0, 'no fabricated lines');
  });

  test('optional album_name parameter', async () => {
    setupMockLRCLIBResponses();
    const client = new LRCLIBClient();
    const options = {
      trackName: 'Test Track',
      artistName: 'Test Artist',
      albumName: 'Test Album'
    };
    const result = await client.lookup(options);
    assert(result.status === 'found', 'album_name should work');
  });

  test('duration parameter', async () => {
    setupMockLRCLIBResponses();
    const client = new LRCLIBClient();
    const options = {
      trackName: 'Test Track',
      artistName: 'Test Artist',
      durationMs: 210000
    };
    const result = await client.lookup(options);
    assert(result.status === 'found', 'duration param should work');
  });
});
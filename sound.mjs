let audio;
let noise;
let fireworkBursts;
let lastFirework = -1;
let masterGain;
let musicGain;
let aircraftBuffer;
let outputLevel = 1;
let musicLevel = .25;
const musicBoost = 1.2;

export function setSoundSettings(volume, muted, musicVolume = .25) {
  outputLevel = muted ? 0 : volume;
  musicLevel = muted ? 0 : musicVolume;
  if (masterGain && audio.state !== 'closed') {
    masterGain.gain.setTargetAtTime(outputLevel, audio.currentTime, .01);
    musicGain.gain.setTargetAtTime(musicLevel * musicBoost, audio.currentTime, .03);
  }
}

function createMusic(context) {
  const sampleRate = 22050;
  const beat = 60 / 112;
  const barLength = 4 * beat;
  const chords = [
    [38, 50, 53, 57], [38, 50, 53, 57], [34, 46, 50, 53], [36, 48, 52, 55],
    [38, 50, 53, 57], [34, 46, 50, 53], [31, 43, 46, 50], [33, 45, 49, 52]
  ];
  const buffer = context.createBuffer(1, chords.length * barLength * sampleRate, sampleRate);
  const samples = buffer.getChannelData(0);

  function mixNote(onset, note, duration, level) {
    const start = Math.round(onset * sampleRate);
    const frequency = 2 * Math.PI * 440 * 2 ** ((note - 69) / 12);
    for (let i = 0; i < duration * sampleRate; i++) {
      const time = i / sampleRate;
      const envelope = Math.min(1, time / .045) * (1 - time / duration) ** 1.4;
      const phase = frequency * time;
      const tone = Math.sin(phase) + .28 * Math.sin(phase * 2) + .12 * Math.sin(phase * 3);
      samples[(start + i) % samples.length] += tone * envelope * level;
    }
  }

  function mixDrum(onset, level) {
    const start = Math.round(onset * sampleRate);
    const duration = .3;
    for (let i = 0; i < duration * sampleRate; i++) {
      const time = i / sampleRate;
      const envelope = Math.min(1, time / .008) * (1 - time / duration) ** 3;
      const phase = 2 * Math.PI * (48 * time + 3 * (1 - Math.exp(-time / .045)));
      samples[(start + i) % samples.length] += Math.sin(phase) * envelope * level;
    }
  }

  chords.forEach((chord, bar) => {
    const start = bar * barLength;
    const [bass, root, third, fifth] = chord;
    const motif = bar % 2 === 0
      ? [[0, root], [1.5, fifth], [2, third], [3, fifth]]
      : [[0, fifth], [1, third], [2.5, root], [3, third]];

    for (const [offset, note] of motif) {
      mixNote(start + offset * beat, note, beat * .95, .028);
    }
    for (const offset of [0, 1, 2, 2.5, 3.5]) {
      mixNote(start + offset * beat, bass, beat * .68, .042);
    }
    mixDrum(start, .09);
    mixDrum(start + 2 * beat, .072);
    mixDrum(start + 3.5 * beat, .035);
  });

  const source = context.createBufferSource();
  source.buffer = buffer;
  source.loop = true;
  return source;
}

export function enableSound() {
  if (!globalThis.AudioContext) return;
  try {
    if (!audio) {
      const context = new AudioContext();
      const output = context.createGain();
      output.gain.value = outputLevel;
      output.connect(context.destination);
      const music = context.createGain();
      music.gain.value = 0;
      music.connect(context.destination);
      const soundtrack = createMusic(context);
      soundtrack.connect(music);
      soundtrack.start();
      music.gain.setTargetAtTime(musicLevel * musicBoost, context.currentTime, .45);
      masterGain = output;
      musicGain = music;
      audio = context;
    }
    if (audio.state === 'suspended') audio.resume().catch(() => {});
  } catch {
    // Audio availability must not block a shot.
  }
}

function createAircraftBuffer(context) {
  const rate = context.sampleRate;
  const buffer = context.createBuffer(1, rate * 2, rate);
  const samples = buffer.getChannelData(0);
  let rumble = 0;
  for (let i = 0; i < samples.length; i++) {
    const time = i / rate;
    const phase = 2 * Math.PI * 52 * time;
    rumble += .08 * (Math.random() * 2 - 1 - rumble);
    const blades = .28 * Math.sin(phase) + .19 * Math.sin(2 * phase) +
      .12 * Math.sin(3 * phase) + .05 * Math.sin(5 * phase);
    const pulse = .81 + .13 * Math.sin(2 * Math.PI * 7 * time);
    const seam = Math.min(1, i / 128, (samples.length - 1 - i) / 128);
    samples[i] = blades * pulse + rumble * .65 * seam;
  }
  return buffer;
}

export function createAircraftEngine() {
  let voice;
  return {
    update(level, pan, pitch, cutoff) {
      if (audio?.state !== 'running' || (!voice && (outputLevel === 0 || level < .003))) return;
      const now = audio.currentTime;
      if (!voice) {
        aircraftBuffer ??= createAircraftBuffer(audio);
        const source = audio.createBufferSource();
        source.buffer = aircraftBuffer;
        source.loop = true;
        source.playbackRate.value = pitch;
        const filter = audio.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = cutoff;
        const gain = audio.createGain();
        gain.gain.value = 0;
        const panner = audio.createStereoPanner();
        panner.pan.value = pan;
        source.connect(filter).connect(gain).connect(panner).connect(masterGain);
        source.onended = () => {
          source.disconnect();
          filter.disconnect();
          gain.disconnect();
          panner.disconnect();
        };
        source.start(now, Math.random() * aircraftBuffer.duration);
        voice = { source, filter, gain, panner };
      }
      voice.gain.gain.setTargetAtTime(level, now, .045);
      voice.panner.pan.setTargetAtTime(pan, now, .06);
      voice.source.playbackRate.setTargetAtTime(pitch, now, .08);
      voice.filter.frequency.setTargetAtTime(cutoff, now, .08);
    },
    stop() {
      if (!voice) return;
      const { source, gain } = voice;
      voice = undefined;
      if (audio.state === 'closed') return;
      const now = audio.currentTime;
      gain.gain.setTargetAtTime(0, now, .025);
      source.stop(now + .15);
    }
  };
}

const effects = {
  rocket: { duration: .85, cutoff: 650, floor: 5200, noise: .48, pitch: 320, bass: .09 },
  torpedo: { duration: .95, cutoff: 450, floor: 100, noise: .26, pitch: 76, bass: .23 },
  hit: { duration: .47, cutoff: 1100, floor: 85, noise: .34, pitch: 85, bass: .20 },
  splash: { duration: .35, cutoff: 2200, floor: 470, noise: .17, pitch: 170, bass: .04 }
};

const cannonSounds = {
  cannon: { level: 1, brightness: 1, pitch: 1 },
  'tower-cannon': { level: .25, brightness: .45, pitch: .78 },
  'ship-cannon': { level: .18, brightness: .64, pitch: .94 }
};

function playGunshot(start, { level, brightness, pitch }) {
  const layers = [
    // muzzle crack, pressure wave, and increasingly diffuse reflections over water
    { delay: 0, duration: .09, cutoff: 5200, floor: 950, volume: .8 },
    { delay: .007, duration: .86, cutoff: 540, floor: 72, volume: 1.3 },
    { delay: .19, duration: .66, cutoff: 700, floor: 120, volume: .25 },
    { delay: .41, duration: .85, cutoff: 370, floor: 65, volume: .17 },
    { delay: .69, duration: .96, cutoff: 230, floor: 55, volume: .09 }
  ];

  for (const { delay, duration, cutoff, floor, volume } of layers) {
    const onset = start + delay;
    const end = onset + duration;
    const burst = audio.createBufferSource();
    burst.buffer = noise;
    const filter = audio.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(cutoff * brightness, onset);
    filter.frequency.exponentialRampToValueAtTime(floor * brightness, end);
    const gain = audio.createGain();
    gain.gain.setValueAtTime(.001, onset);
    gain.gain.linearRampToValueAtTime(volume * level, onset + .002 + delay * .14);
    gain.gain.exponentialRampToValueAtTime(.001, end);
    burst.connect(filter).connect(gain).connect(masterGain);
    burst.start(onset, Math.random() * (noise.duration - duration));
    burst.stop(end);
  }

  const boom = audio.createOscillator();
  boom.type = 'triangle';
  boom.frequency.setValueAtTime(94 * pitch, start);
  boom.frequency.exponentialRampToValueAtTime(47 * pitch, start + .22);
  const gain = audio.createGain();
  gain.gain.setValueAtTime(.001, start);
  gain.gain.linearRampToValueAtTime(.32 * level, start + .016);
  gain.gain.exponentialRampToValueAtTime(.001, start + .39);
  boom.connect(gain).connect(masterGain);
  boom.start(start);
  boom.stop(start + .39);
}

const fireworkSounds = [
  { crack: .36, rumble: .15, pitch: 43, tail: .085, sparks: 17 },
  { crack: .48, rumble: .06, pitch: 61, tail: .055, sparks: 7 },
  { crack: .26, rumble: .23, pitch: 36, tail: .115, sparks: 11 },
  { crack: .32, rumble: .11, pitch: 52, tail: .075, sparks: 24 }
];

function createFireworkBurst(context, { crack, rumble, pitch, tail, sparks }) {
  const rate = context.sampleRate;
  const buffer = context.createBuffer(1, Math.ceil(.85 * rate), rate);
  const samples = buffer.getChannelData(0);
  let lowNoise = 0;
  for (let i = 0; i < samples.length; i++) {
    const time = i / rate;
    const white = Math.random() * 2 - 1;
    lowNoise += .045 * (white - lowNoise);
    const phase = 2 * Math.PI * (pitch * time + 2.4 * (1 - Math.exp(-time / .05)));
    samples[i] = Math.min(1, time / .001) * (
      white * crack * Math.exp(-time / .009) +
      (lowNoise * .32 + Math.sin(phase) * rumble) * Math.exp(-time / tail)
    );
  }

  for (let i = 0; i < sparks; i++) {
    const onset = .055 + (i + Math.random()) * .025;
    const offset = Math.round(onset * rate);
    const level = (.075 + Math.random() * .12) * Math.exp(-onset / .33);
    const decay = .0014 + Math.random() * .0025;
    let previous = 0;
    for (let j = 0; j < .024 * rate; j++) {
      const white = Math.random() * 2 - 1;
      samples[offset + j] += (white - previous) * level * Math.exp(-j / (rate * decay));
      previous = white;
    }
  }
  return buffer;
}

export function playSound(name) {
  if (!audio || audio.state === 'closed' || outputLevel === 0) return;
  const cannon = cannonSounds[name];
  if (cannon && name !== 'cannon' && audio.state !== 'running') return;
  if (name === 'firework') {
    fireworkBursts ??= fireworkSounds.map(effect => createFireworkBurst(audio, effect));
    const offset = 1 + Math.floor(Math.random() * (fireworkBursts.length - 1));
    lastFirework = (lastFirework + offset) % fireworkBursts.length;
    const burst = audio.createBufferSource();
    burst.buffer = fireworkBursts[lastFirework];
    burst.playbackRate.value = .92 + Math.random() * .17;
    burst.connect(masterGain);
    burst.start();
    return;
  }
  if (!noise) {
    noise = audio.createBuffer(1, audio.sampleRate, audio.sampleRate);
    const samples = noise.getChannelData(0);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
  }
  const start = audio.currentTime;
  if (cannon) {
    playGunshot(start, cannon);
    return;
  }

  const effect = effects[name];
  const end = start + effect.duration;
  const burst = audio.createBufferSource();
  burst.buffer = noise;
  const filter = audio.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(effect.cutoff, start);
  filter.frequency.exponentialRampToValueAtTime(effect.floor, end);
  const noiseGain = audio.createGain();
  noiseGain.gain.setValueAtTime(effect.noise, start);
  noiseGain.gain.exponentialRampToValueAtTime(.001, end);
  burst.connect(filter).connect(noiseGain).connect(masterGain);
  burst.start(start);
  burst.stop(end);

  const bass = audio.createOscillator();
  bass.frequency.setValueAtTime(effect.pitch, start);
  bass.frequency.exponentialRampToValueAtTime(40, end);
  const bassGain = audio.createGain();
  bassGain.gain.setValueAtTime(effect.bass, start);
  bassGain.gain.exponentialRampToValueAtTime(.001, end);
  bass.connect(bassGain).connect(masterGain);
  bass.start(start);
  bass.stop(end);
}

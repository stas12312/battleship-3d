let audio;
let noise;
let masterGain;
let outputLevel = 1;

export function setSoundSettings(volume, muted) {
  outputLevel = muted ? 0 : volume;
  if (masterGain && audio.state !== 'closed') {
    masterGain.gain.setTargetAtTime(outputLevel, audio.currentTime, .01);
  }
}

export function enableSound() {
  if (!globalThis.AudioContext) return;
  try {
    if (!audio) {
      const context = new AudioContext();
      const output = context.createGain();
      output.gain.value = outputLevel;
      output.connect(context.destination);
      masterGain = output;
      audio = context;
    }
    if (audio.state === 'suspended') audio.resume().catch(() => {});
  } catch {
    // Audio availability must not block a shot.
  }
}

const effects = {
  airstrike: { duration: .95, cutoff: 1050, floor: 760, noise: .16, pitch: 145, bass: .13 },
  rocket: { duration: .85, cutoff: 650, floor: 5200, noise: .48, pitch: 320, bass: .09 },
  torpedo: { duration: .95, cutoff: 450, floor: 100, noise: .26, pitch: 76, bass: .23 },
  hit: { duration: .47, cutoff: 1100, floor: 85, noise: .34, pitch: 85, bass: .20 },
  splash: { duration: .35, cutoff: 2200, floor: 470, noise: .17, pitch: 170, bass: .04 }
};

function playGunshot(start) {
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
    filter.frequency.setValueAtTime(cutoff, onset);
    filter.frequency.exponentialRampToValueAtTime(floor, end);
    const gain = audio.createGain();
    gain.gain.setValueAtTime(.001, onset);
    gain.gain.linearRampToValueAtTime(volume, onset + .002 + delay * .14);
    gain.gain.exponentialRampToValueAtTime(.001, end);
    burst.connect(filter).connect(gain).connect(masterGain);
    burst.start(onset, Math.random() * (noise.duration - duration));
    burst.stop(end);
  }

  const boom = audio.createOscillator();
  boom.type = 'triangle';
  boom.frequency.setValueAtTime(94, start);
  boom.frequency.exponentialRampToValueAtTime(47, start + .22);
  const gain = audio.createGain();
  gain.gain.setValueAtTime(.001, start);
  gain.gain.linearRampToValueAtTime(.32, start + .016);
  gain.gain.exponentialRampToValueAtTime(.001, start + .39);
  boom.connect(gain).connect(masterGain);
  boom.start(start);
  boom.stop(start + .39);
}

export function playSound(name) {
  if (!audio || audio.state === 'closed' || outputLevel === 0) return;
  if (!noise) {
    noise = audio.createBuffer(1, audio.sampleRate, audio.sampleRate);
    const samples = noise.getChannelData(0);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
  }
  const start = audio.currentTime;
  if (name === 'cannon') {
    playGunshot(start);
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

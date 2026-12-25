const MAX_ALIGNMENT: usize = 16;
const MIN_CORRELATION: f32 = 0.68;
const SWITCH_FADE: usize = 128;

#[derive(Clone)]
struct ChannelMeter {
    last: f32,
    high_pass: f32,
    speech_band: f32,
    noise_floor: f32,
}

impl Default for ChannelMeter {
    fn default() -> Self {
        Self {
            last: 0.0,
            high_pass: 0.0,
            speech_band: 0.0,
            noise_floor: 0.001,
        }
    }
}

impl ChannelMeter {
    fn quality(&mut self, samples: &[i16], channels: usize, index: usize) -> f32 {
        let mut speech_energy = 0.0;
        let mut broadband_energy = 0.0;
        let mut clipped = 0;
        for &sample in samples[index..].iter().step_by(channels) {
            let sample = f32::from(sample) / 32768.0;
            self.high_pass = 0.96 * (self.high_pass + sample - self.last);
            self.last = sample;
            self.speech_band += 0.48 * (self.high_pass - self.speech_band);
            speech_energy += self.speech_band * self.speech_band;
            broadband_energy += self.high_pass * self.high_pass;
            clipped += usize::from(sample.abs() >= 0.985);
        }
        let frames = (samples.len() / channels) as f32;
        let rms = (speech_energy / frames).sqrt();
        let change = if rms < self.noise_floor { 0.35 } else { 0.012 };
        self.noise_floor = (self.noise_floor + change * (rms - self.noise_floor)).max(0.0008);
        let voice_fraction = (speech_energy / broadband_energy.max(1.0e-8)).sqrt();
        let clipping_penalty = (1.0 - 12.0 * clipped as f32 / frames).max(0.05);
        (rms / self.noise_floor.sqrt()) * voice_fraction * clipping_penalty
    }
}

/// Fuses time-aligned input channels from one device. The clearest channel remains audible
/// even when other channels are unrelated, silent, out of polarity or clipped.
pub struct ChannelMixer {
    meters: Vec<ChannelMeter>,
    anchor: Option<usize>,
}

impl ChannelMixer {
    pub fn new(channels: usize) -> Self {
        Self {
            meters: vec![ChannelMeter::default(); channels],
            anchor: None,
        }
    }

    pub fn append(&mut self, samples: &[i16], output: &mut Vec<i16>) {
        let channels = self.meters.len();
        if channels == 1 {
            output.extend_from_slice(samples);
            return;
        }
        let frames = samples.len() / channels;
        if frames == 0 {
            return;
        }
        let quality: Vec<_> = self
            .meters
            .iter_mut()
            .enumerate()
            .map(|(index, meter)| meter.quality(samples, channels, index))
            .collect();
        let best = (0..channels)
            .max_by(|&a, &b| quality[a].total_cmp(&quality[b]))
            .unwrap();
        let previous = self.anchor.unwrap_or(best);
        let anchor = if quality[best] > quality[previous] * 1.22 {
            best
        } else {
            previous
        };
        self.anchor = Some(anchor);

        let mut contributors = vec![(anchor, 0, 1.0)];
        let mut total_weight = 1.0;
        for (index, score) in quality.iter().enumerate() {
            if index == anchor || *score < quality[anchor] * 0.22 {
                continue;
            }
            let (offset, correlation) = align(samples, channels, anchor, index);
            if correlation.abs() >= MIN_CORRELATION {
                let weight = 0.75
                    * (score / quality[anchor].max(0.0001)).min(1.0)
                    * correlation
                    * correlation;
                contributors.push((index, offset, weight.copysign(correlation)));
                total_weight += weight;
            }
        }

        output.reserve(frames);
        let fade_frames = SWITCH_FADE.min(frames);
        for frame in 0..frames {
            let sum: f32 = contributors
                .iter()
                .map(|&(index, offset, weight)| {
                    let aligned = frame.saturating_add_signed(offset).min(frames - 1);
                    f32::from(samples[aligned * channels + index]) * weight
                })
                .sum();
            let mut mixed = sum / total_weight;
            if anchor != previous && frame < fade_frames {
                let blend = (frame + 1) as f32 / fade_frames as f32;
                mixed =
                    f32::from(samples[frame * channels + previous]) * (1.0 - blend) + mixed * blend;
            }
            output.push(mixed.round() as i16);
        }
    }
}

fn align(samples: &[i16], channels: usize, anchor: usize, candidate: usize) -> (isize, f32) {
    let frames = samples.len() / channels;
    if frames <= 2 * MAX_ALIGNMENT + 20 {
        return (0, 0.0);
    }
    let mut best = (0, 0.0f32);
    for offset in std::iter::once(0)
        .chain(1..=MAX_ALIGNMENT as isize)
        .chain(-(MAX_ALIGNMENT as isize)..0)
    {
        let (mut x, mut y, mut xx, mut yy, mut xy, mut n) = (0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
        for frame in (MAX_ALIGNMENT..frames - MAX_ALIGNMENT).step_by(3) {
            let a = f32::from(samples[frame * channels + anchor]);
            let b = f32::from(samples[frame.saturating_add_signed(offset) * channels + candidate]);
            x += a;
            y += b;
            xx += a * a;
            yy += b * b;
            xy += a * b;
            n += 1.0;
        }
        let variance = ((xx - x * x / n).max(0.0) * (yy - y * y / n).max(0.0)).sqrt();
        if variance > 1.0 {
            let correlation = ((xy - x * y / n) / variance).clamp(-1.0, 1.0);
            if correlation.abs() > best.1.abs() + 0.002 {
                best = (offset, correlation);
            }
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mono_passthrough_and_live_second_channel_survives_a_dead_first_channel() {
        let signal: Vec<i16> = (0..1600)
            .map(|i| ((i * 71) % 15000 - 7500) as i16)
            .collect();
        let mut output = Vec::new();
        ChannelMixer::new(1).append(&signal, &mut output);
        assert_eq!(output, signal);
        let samples: Vec<_> = signal.iter().flat_map(|&sample| [0, sample]).collect();
        output.clear();
        ChannelMixer::new(2).append(&samples, &mut output);
        assert_eq!(output, signal);
    }

    #[test]
    fn aligned_channels_do_not_cancel_when_one_input_is_inverted_and_delayed() {
        let signal: Vec<i16> = (0..1600)
            .map(|i| ((i * 727) % 15001 - 7500) as i16)
            .collect();
        let samples: Vec<_> = signal
            .iter()
            .enumerate()
            .flat_map(|(i, &sample)| [sample, -signal[i.saturating_sub(5)]])
            .collect();
        assert_eq!(align(&samples, 2, 0, 1), (5, -1.0));
        let mut mixer = ChannelMixer::new(2);
        mixer.anchor = Some(0);
        let mut output = Vec::new();
        mixer.append(&samples, &mut output);
        assert_eq!(&output[16..1584], &signal[16..1584]);
    }

    #[test]
    fn clipping_in_one_channel_does_not_overpower_a_clean_channel() {
        let signal: Vec<_> = (0..1600)
            .map(|i| ((i * 137) % 6001 - 3000) as i16)
            .collect();
        let samples: Vec<_> = signal
            .iter()
            .enumerate()
            .flat_map(|(i, &sample)| [if i % 2 == 0 { i16::MAX } else { i16::MIN }, sample])
            .collect();
        let mut output = Vec::new();
        ChannelMixer::new(2).append(&samples, &mut output);
        assert_eq!(output, signal);
    }
}

export interface WallpaperItem {
  id: string;
  name: string;
  category: 'Cyberpunk' | 'Anime & Lo-Fi' | 'Synthwave' | 'Dark & Minimal' | 'Cosmic & Space' | 'Nature';
  type: 'video' | 'image';
  url: string;
  thumbnail: string;
  resolution?: string;
  author?: string;
}

const makeUhd = (
  id: string,
  name: string,
  category: WallpaperItem['category'],
  photoId: string,
  author: string = 'Unsplash 8K UHD'
): WallpaperItem => {
  const base = `https://images.unsplash.com/${photoId}`;
  return {
    id,
    name,
    category,
    type: 'image',
    url: `${base}?fm=jpg&w=7680&q=95&cs=srgb&fit=max`,
    thumbnail: `${base}?fm=webp&w=600&q=80&fit=crop`,
    resolution: '8K UHD',
    author,
  };
};

export const LIVE_WALLPAPERS: WallpaperItem[] = [
  {
    id: 'live-aurora-horizon',
    name: 'Aurora Horizon Loop',
    category: 'Synthwave',
    type: 'video',
    url: 'live-preset://aurora-horizon',
    thumbnail: '',
    resolution: '60 FPS LIVE',
    author: 'SoundCloud Motion',
  },
  {
    id: 'live-cyber-rain',
    name: 'Cyber Neon Rain',
    category: 'Cyberpunk',
    type: 'video',
    url: 'live-preset://cyber-rain',
    thumbnail: '',
    resolution: '60 FPS LIVE',
    author: 'SoundCloud Motion',
  },
  {
    id: 'live-neon-grid',
    name: 'Synthwave Horizon Grid',
    category: 'Synthwave',
    type: 'video',
    url: 'live-preset://neon-grid',
    thumbnail: '',
    resolution: '60 FPS LIVE',
    author: 'SoundCloud Motion',
  },
  {
    id: 'live-obsidian-waves',
    name: 'Obsidian Silk Depth',
    category: 'Dark & Minimal',
    type: 'video',
    url: 'live-preset://obsidian-waves',
    thumbnail: '',
    resolution: '60 FPS LIVE',
    author: 'SoundCloud Motion',
  },
  {
    id: 'live-cosmic-warp',
    name: 'Cosmic Starfield Warp',
    category: 'Cosmic & Space',
    type: 'video',
    url: 'live-preset://cosmic-warp',
    thumbnail: '',
    resolution: '60 FPS LIVE',
    author: 'SoundCloud Motion',
  },
  {
    id: 'live-lofi-bokeh',
    name: 'Lo-Fi Midnight Bokeh',
    category: 'Anime & Lo-Fi',
    type: 'video',
    url: 'live-preset://lofi-bokeh',
    thumbnail: '',
    resolution: '60 FPS LIVE',
    author: 'SoundCloud Motion',
  },
];

export const STATIC_WALLPAPERS: WallpaperItem[] = [
  makeUhd('uhd-city-1', 'Tokyo Shinjuku Rain Night', 'Cyberpunk', 'photo-1542051841857-5f90071e7989'),
  makeUhd('uhd-city-2', 'Shinjuku Neon Crossing', 'Cyberpunk', 'photo-1503899036084-c55cdd92da26'),
  makeUhd('uhd-city-3', 'Midnight Metropolis Skyline', 'Cyberpunk', 'photo-1514565131-fce0801e5785'),
  makeUhd('uhd-city-4', 'Tokyo Alley Neon Reflection', 'Cyberpunk', 'photo-1536098561742-ca998e48cbcc'),
  makeUhd('uhd-city-5', 'Downtown Rainy Tower', 'Cyberpunk', 'photo-1540959733332-eab4deabeeaf'),
  makeUhd('uhd-city-6', 'Cyber Hardware Macro', 'Cyberpunk', 'photo-1550745165-9bc0b252726f'),

  makeUhd('uhd-audio-1', 'Studio Analog Microphone', 'Anime & Lo-Fi', 'photo-1511671782779-c97d3d27a1d4'),
  makeUhd('uhd-audio-2', 'Warm Stage Vinyl Atmosphere', 'Anime & Lo-Fi', 'photo-1514320291840-2e0a9bf2a9ae'),
  makeUhd('uhd-audio-3', 'Club Console Mixing Desk', 'Anime & Lo-Fi', 'photo-1470225620780-dba8ba36b745'),
  makeUhd('uhd-audio-4', 'Mastering Studio Monitors', 'Anime & Lo-Fi', 'photo-1598488035139-bdbb2231ce04'),
  makeUhd('uhd-audio-5', 'Dark Headphones Minimal', 'Anime & Lo-Fi', 'photo-1518609878373-06d740f60d8b'),
  makeUhd('uhd-audio-6', 'Live Concert Silhouette', 'Anime & Lo-Fi', 'photo-1493225457124-a3eb161ffa5f'),

  makeUhd('uhd-synth-1', 'Purple Horizon Gradient', 'Synthwave', 'photo-1518709268805-4e9042af9f23'),
  makeUhd('uhd-synth-2', 'Liquid Chrome Abstract', 'Synthwave', 'photo-1579546929518-9e396f3cc809'),
  makeUhd('uhd-synth-3', 'Velvet Ribbon Waves', 'Synthwave', 'photo-1618005182384-a83a8bd57fbe'),
  makeUhd('uhd-synth-4', 'Neon Prism Flow', 'Synthwave', 'photo-1614850523459-c2f4c699c52e'),
  makeUhd('uhd-synth-5', 'Iridescent Glass Sculpture', 'Synthwave', 'photo-1634017839464-5c339ebe3cb4'),

  makeUhd('uhd-dark-1', 'Obsidian Mountain Ridge', 'Dark & Minimal', 'photo-1519681393784-d120267933ba'),
  makeUhd('uhd-dark-2', 'Monochrome Dusk Horizon', 'Dark & Minimal', 'photo-1507400492013-162706c8c05e'),
  makeUhd('uhd-dark-3', 'Matte Studio Hardware', 'Dark & Minimal', 'photo-1531297484001-80022131f5a1'),
  makeUhd('uhd-dark-4', 'Deep Slate Fog Texture', 'Dark & Minimal', 'photo-1478760329108-5c3ed9d495a0'),
  makeUhd('uhd-dark-5', 'Dark Asphalt Desert Road', 'Dark & Minimal', 'photo-1500530855697-b586d89ba3ee'),

  makeUhd('uhd-space-1', 'Starry Night Milky Way', 'Cosmic & Space', 'photo-1506703719100-a0f3a48c0f86'),
  makeUhd('uhd-space-2', 'Deep Space Nebula Core', 'Cosmic & Space', 'photo-1462331940025-496dfbfc7564'),
  makeUhd('uhd-space-3', 'Earth From Low Orbit', 'Cosmic & Space', 'photo-1451187580459-43490279c0fa'),
  makeUhd('uhd-space-4', 'Deep Violet Starfield', 'Cosmic & Space', 'photo-1534796636912-3b95b3ab5986'),
  makeUhd('uhd-space-5', 'Cosmic Dust Cloud', 'Cosmic & Space', 'photo-1465101162946-4377e57745c3'),
  makeUhd('uhd-space-6', 'Andromeda Night Sky', 'Cosmic & Space', 'photo-1444703686981-a3abbc4d4fe3'),

  makeUhd('uhd-nature-1', 'Alpine Forest Mist', 'Nature', 'photo-1470071459604-3b5ec3a7fe05'),
  makeUhd('uhd-nature-2', 'Yosemite Valley Reflection', 'Nature', 'photo-1506744038136-46273834b3fb'),
  makeUhd('uhd-nature-3', 'Moody Coastal Cliff', 'Nature', 'photo-1509198397868-475647b2a1e5'),
  makeUhd('uhd-nature-4', 'Minimalist Twilight Bokeh', 'Nature', 'photo-1513151233558-d860c5398176'),
];

export const ALL_WALLPAPERS: WallpaperItem[] = [...LIVE_WALLPAPERS, ...STATIC_WALLPAPERS];

// Fill GOOGLE_CLIENT_ID after creating the OAuth "Web application" client (see README).
// Leaving it empty runs the app on example data.
export const GOOGLE_CLIENT_ID = '991941158579-3vr4i2dgbf9tmbcpdaq51eptrf5jgb36.apps.googleusercontent.com';

export const SCOPES = [
  'https://www.googleapis.com/auth/calendar',
  'https://www.googleapis.com/auth/drive.appdata',
].join(' ');

// Calendars the app creates and owns in your Google account.
export const CC_CALENDARS = {
  catchup: 'CC Catch-up',
  gym: 'CC Gym',
  admin: 'CC Admin',
};

// Darlington (home) and Durham (lower Mountjoy / Science Site).
export const PLACES = {
  home: { name: 'Darlington', lat: 54.524, lon: -1.553 },
  uni: { name: 'Durham', lat: 54.767, lon: -1.572 },
};
export const COMMUTE_MIN = 45;

// Ride thresholds. Gusts km/h, rain mm/h, temperature degC.
export const RIDE = {
  noGust: 55, careGust: 40,
  noRain: 1.0, careRain: 0.2,
  noTemp: 1, careTemp: 4,
};

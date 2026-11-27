require('dotenv').config();
(async () => {
  const resp = await fetch('http://localhost:5000/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'petani.demo@agrocelebes.local', password: 'AgroCelebes2026!' })
  });
  console.log('STATUS:', resp.status);
  console.log('BODY:', await resp.text());
  console.log('SET-COOKIE:', resp.headers.get('set-cookie'));
})();

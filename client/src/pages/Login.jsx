import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../auth';
import { Button, Input } from '../components';

export default function Login() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    if (!email.trim() || !password) { setError('Enter your email and password'); return; }
    setBusy(true);
    setError('');
    try {
      await login(email.trim(), password);
      navigate('/');
    } catch (err) {
      setError(err.message || 'Login failed');
      setPassword('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-navy p-4">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center h-16 w-16 rounded-2xl bg-gold text-navy text-2xl font-extrabold mb-4">
            EFS
          </div>
          <h1 className="text-2xl font-extrabold text-white">EFS Garments Manufacturing</h1>
          <p className="text-gray-300 text-sm mt-1">Production Tracker — sign in with your email</p>
        </div>

        <div className="bg-white rounded-2xl shadow-xl p-6">
          {error && <p className="text-center text-red-600 text-sm mb-3">{error}</p>}
          <form onSubmit={submit} className="space-y-3">
            <label className="block">
              <span className="block text-sm font-medium text-gray-600 mb-1">Email</span>
              <Input type="email" autoFocus autoComplete="username" value={email}
                onChange={(e) => { setError(''); setEmail(e.target.value); }} placeholder="you@example.com" />
            </label>
            <label className="block">
              <span className="block text-sm font-medium text-gray-600 mb-1">Password</span>
              <Input type="password" autoComplete="current-password" value={password}
                onChange={(e) => { setError(''); setPassword(e.target.value); }} placeholder="Your password" />
            </label>
            <Button type="submit" variant="primary" className="w-full" disabled={busy || !email.trim() || !password}>
              {busy ? 'Signing in…' : 'Sign In'}
            </Button>
          </form>
        </div>

        <p className="text-center text-gray-400 text-xs mt-6 leading-relaxed">
          This system is intended exclusively for authorized personnel of EFS Garments Manufacturing.
        </p>
      </div>
    </div>
  );
}

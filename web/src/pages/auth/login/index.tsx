import { useEffect, useState } from 'react';
import { LockOutlined, UserOutlined } from '@ant-design/icons';
import { Button, Form, Input } from 'antd';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router-dom';

import * as api from '@/api/auth.ts';
import { existToken, setToken } from '@/lib/cookie.ts';
import { Head } from '@/components/head.tsx';

import { MiosAuthFrame } from '../mios-auth.tsx';
import { Tips } from './tips.tsx';

export const Login = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [isLoading, setIsLoading] = useState(false);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    if (existToken()) {
      const redirect = searchParams.get('redirect');
      navigate(redirect || '/', { replace: true });
    }
  }, []);

  useEffect(() => {
    if (msg) {
      setTimeout(() => setMsg(''), 3000);
    }
  }, [msg]);

  function login(values: any) {
    if (isLoading) return;
    setIsLoading(true);

    const username = values.username;
    const password = values.password;

    api
      .login(username, password)
      .then((rsp: any) => {
        if (rsp.code !== 0) {
          setMsg(rsp.code === -2 ? t('auth.invalidUser') : t('auth.error'));
          return;
        }

        setMsg('');
        setToken(rsp.data.token);

        const redirect = searchParams.get('redirect');
        navigate(redirect || '/', { replace: true });
        window.location.reload();
      })
      .catch(() => {
        setMsg(t('auth.error'));
      })
      .finally(() => {
        setIsLoading(false);
      });
  }

  return (
    <>
      <Head title={t('head.login')} />

      <MiosAuthFrame
        onWordmarkClick={(el) => {
          el.classList.add('animate-spin');
          setTimeout(() => {
            el.classList.remove('animate-spin');
          }, 1000);
        }}
      >
        <Form className="mios-auth-form" initialValues={{ remember: true }} onFinish={login}>
          <Form.Item
            name="username"
            rules={[{ required: true, message: t('auth.noEmptyUsername'), min: 1 }]}
          >
            <Input prefix={<UserOutlined />} placeholder={t('auth.placeholderUsername')} />
          </Form.Item>

          <Form.Item
            name="password"
            rules={[{ required: true, message: t('auth.noEmptyPassword'), min: 1 }]}
          >
            <Input
              prefix={<LockOutlined />}
              type="password"
              placeholder={t('auth.placeholderPassword')}
            />
          </Form.Item>

          <div className="mios-auth-msg" role="alert">
            {msg}
          </div>

          <Form.Item>
            <Button type="primary" htmlType="submit" className="w-full" loading={isLoading}>
              {t('auth.loginButtonText')}
            </Button>
          </Form.Item>

          <div className="flex justify-end text-sm">
            <Tips />
          </div>
        </Form>
      </MiosAuthFrame>
    </>
  );
};

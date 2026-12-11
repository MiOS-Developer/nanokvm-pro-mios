import { useEffect, useState } from 'react';
import { LockOutlined, UserOutlined } from '@ant-design/icons';
import { Button, Form, Input, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import * as api from '@/api/auth.ts';
import { removeToken } from '@/lib/cookie.ts';
import { Head } from '@/components/head.tsx';

import { MiosAuthFrame } from '../mios-auth.tsx';

export const Password = () => {
  const { t } = useTranslation();
  const [msg, setMsg] = useState('');
  const navigate = useNavigate();

  useEffect(() => {
    if (msg) {
      setTimeout(() => setMsg(''), 3000);
    }
  }, [msg]);

  function changePassword(values: any) {
    if (values.password !== values.password2) {
      setMsg(t('auth.differentPassword'));
      return;
    }
    if (!validateString(values.username)) {
      setMsg(t('auth.illegalUsername'));
      return;
    }
    if (!validateString(values.password)) {
      setMsg('auth.illegalPassword');
      return;
    }

    const username = values.username;
    const password = values.password;

    api
      .changePassword(username, password)
      .then((rsp: any) => {
        if (rsp.code !== 0) {
          setMsg(t('auth.error'));
          return;
        }

        removeToken();
        navigate('/auth/login', { replace: true });
      })
      .catch(() => {
        setMsg(t('auth.error'));
      });
  }

  function validateString(str: string) {
    const regex = /['"\\/]/;
    return !regex.test(str);
  }

  function cancel() {
    window.location.replace('/');
  }

  return (
    <>
      <Head title={t('head.changePassword')} />

      <MiosAuthFrame wide>
        <h2 className="mios-auth-title">{t('auth.changePassword')}</h2>

        <Form className="mios-auth-form" initialValues={{ remember: true }} onFinish={changePassword}>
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

          <Form.Item
            name="password2"
            rules={[{ required: true, message: t('auth.noEmptyPassword'), min: 1 }]}
          >
            <Input
              prefix={<LockOutlined />}
              type="password"
              placeholder={t('auth.placeholderPassword2')}
            />
          </Form.Item>

          <div className="mios-auth-msg" role="alert">
            {msg}
          </div>
          <Form.Item>
            <div className="flex w-full space-x-2">
              <Button type="primary" htmlType="submit" className="w-1/2">
                {t('auth.ok')}
              </Button>
              <Button className="w-1/2" onClick={cancel}>
                {t('auth.cancel')}
              </Button>
            </div>
          </Form.Item>
        </Form>

        <div className="mios-card mios-auth-note">
          <div className="flex flex-col">
            <div>{t('auth.tips.change1')}</div>

            <ul className="list-outside list-decimal ps-5">
              <li>{t('auth.tips.change2')}</li>
              <li>{t('auth.tips.change3')}</li>
            </ul>

            <div className="flex items-center space-x-1">
              <span>{t('auth.tips.change4')}</span>
              <Typography.Link
                href="https://wiki.sipeed.com/hardware/en/kvm/NanoKVM_Pro/extended.html#Factory-Reset"
                target="_blank"
              >
                Reset
              </Typography.Link>
            </div>
          </div>
        </div>
      </MiosAuthFrame>
    </>
  );
};

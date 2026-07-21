import jwt from 'jsonwebtoken';
import { pool } from './database.js';
const secret=process.env.JWT_SECRET;if(!secret)throw new Error('JWT_SECRET must be configured.');
export const userDto=user=>({id:user.id,email:user.email,fullName:user.full_name,phone:user.phone,role:user.role,branchId:user.branch_id,branchName:user.branch_name,systemAdmin:user.is_system_admin,mustChangePassword:user.must_change_password,active:user.active,createdAt:user.created_at});
export const branchDto=branch=>({id:branch.id,name:branch.name,stockEggs:branch.stock_eggs,active:branch.active,createdAt:branch.created_at});
export const sign=user=>jwt.sign({id:user.id,role:user.role},secret,{expiresIn:'7d'});
export async function auth(req,res,next){try{const raw=req.get('authorization')?.replace('Bearer ','');if(!raw)throw 0;const claims=jwt.verify(raw,secret),{rows:[user]}=await pool.query(`SELECT u.*,b.name branch_name FROM yolkbook_users u LEFT JOIN yolkbook_branches b ON b.id=u.branch_id WHERE u.id=$1 AND u.active=true`,[claims.id]);if(!user)throw 0;req.user=user;next()}catch(_){res.status(401).json({error:'Login required.'})}}
export const admin=(req,res,next)=>req.user.role==='admin'?next():res.status(403).json({error:'Admin access required.'});
export const ready=(req,res,next)=>req.user.must_change_password?res.status(403).json({error:'Change your temporary password first.',code:'PASSWORD_CHANGE_REQUIRED'}):next();
export const system=(req,res,next)=>req.user.is_system_admin?next():res.status(403).json({error:'System-admin access required.'});

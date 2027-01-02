CREATE VIEW v_goal_merged AS
 SELECT day,
    count(*) AS merged_issues
   FROM v_goal_merged_issues
  GROUP BY day;
